use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tokio::sync::watch;
use tungstenite::Message;

use crate::types::{ClientCommand, SharedControl};

const WS_ADDR: &str = "127.0.0.1:9001";

pub fn run_server(
    control: Arc<SharedControl>,
    frame_rx: watch::Receiver<Arc<String>>,
) -> Result<(), std::io::Error> {
    let listener = TcpListener::bind(WS_ADDR)?;
    eprintln!("[ws] Resonance Lab WebSocket server listening on ws://{WS_ADDR}");

    for stream_res in listener.incoming() {
        match stream_res {
            Ok(stream) => {
                let peer = stream
                    .peer_addr()
                    .map(|a| a.to_string())
                    .unwrap_or_else(|_| "unknown".to_string());
                let client_control = Arc::clone(&control);
                let client_rx = frame_rx.clone();
                thread::Builder::new()
                    .name(format!("ws-client-{peer}"))
                    .spawn(move || {
                        handle_client(stream, &peer, client_control, client_rx);
                    })
                    .ok();
            }
            Err(err) => {
                eprintln!("[ws] accept error: {err}");
            }
        }
    }

    Ok(())
}

fn handle_client(
    stream: TcpStream,
    peer: &str,
    control: Arc<SharedControl>,
    mut frame_rx: watch::Receiver<Arc<String>>,
) {
    if let Err(err) = stream.set_nodelay(true) {
        eprintln!("[ws] set_nodelay failed for {peer}: {err}");
    }

    let mut ws = match tungstenite::accept(stream) {
        Ok(ws) => ws,
        Err(err) => {
            eprintln!("[ws] handshake failed for {peer}: {err}");
            return;
        }
    };

    if let Err(err) = ws
        .get_mut()
        .set_read_timeout(Some(Duration::from_millis(4)))
    {
        eprintln!("[ws] set_read_timeout failed for {peer}: {err}");
    }
    let _ = ws
        .get_mut()
        .set_write_timeout(Some(Duration::from_millis(500)));

    eprintln!("[ws] client connected: {peer}");

    // Send the most recent frame right away if available
    {
        let initial = frame_rx.borrow_and_update().clone();
        if !initial.is_empty() && ws.send(Message::text(initial.as_str())).is_err() {
            eprintln!("[ws] client disconnected during initial send: {peer}");
            return;
        }
    }

    loop {
        // Poll incoming commands until socket times out (up to 4ms)
        let mut timed_out = false;
        for _ in 0..8 {
            match ws.read() {
                Ok(Message::Text(utf8)) => {
                    apply_command(utf8.as_str(), &control);
                }
                Ok(Message::Close(_)) => {
                    let _ = ws.close(None);
                    eprintln!("[ws] client closed: {peer}");
                    return;
                }
                Ok(Message::Ping(_)) | Ok(Message::Pong(_)) | Ok(Message::Binary(_)) => {}
                Ok(Message::Frame(_)) => {}
                Err(tungstenite::Error::Io(ref e))
                    if e.kind() == ErrorKind::WouldBlock || e.kind() == ErrorKind::TimedOut =>
                {
                    timed_out = true;
                    break;
                }
                Err(tungstenite::Error::ConnectionClosed | tungstenite::Error::AlreadyClosed) => {
                    eprintln!("[ws] client disconnected: {peer}");
                    return;
                }
                Err(err) => {
                    eprintln!("[ws] read error from {peer}: {err}");
                    return;
                }
            }
        }

        match frame_rx.has_changed() {
            Ok(true) => {
                let payload = frame_rx.borrow_and_update().clone();
                if !payload.is_empty() {
                    if let Err(err) = ws.send(Message::text(payload.as_str())) {
                        eprintln!("[ws] send error to {peer}: {err}");
                        return;
                    }
                }
            }
            Ok(false) => {
                if !timed_out {
                    thread::sleep(Duration::from_millis(2));
                }
            }
            Err(_) => {
                // Sender dropped (shutting down)
                let _ = ws.close(None);
                return;
            }
        }
    }
}

fn apply_command(raw: &str, control: &SharedControl) {
    match serde_json::from_str::<ClientCommand>(raw) {
        Ok(ClientCommand::SetSource { mode }) => {
            control.set_source_mode(mode);
            eprintln!("[ws] command: set_source -> {mode:?}");
        }
        Ok(ClientCommand::SetSynthPreset { preset }) => {
            control.set_synth_preset(preset);
            eprintln!("[ws] command: set_synth_preset -> {preset:?}");
        }
        Err(err) => {
            eprintln!("[ws] ignoring invalid client command ({err}): {raw}");
        }
    }
}
