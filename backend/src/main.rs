mod audio;
mod dsp;
mod synth;
mod types;
mod ws_server;

use std::sync::Arc;
use tokio::sync::watch;

use crate::audio::WasapiCapture;
use crate::types::SharedControl;

fn main() {
    eprintln!("[main] Starting Resonance Lab DSP Engine...");

    let control = Arc::new(SharedControl::new());
    let wasapi_capture = WasapiCapture::start();

    let (frame_tx, frame_rx) = watch::channel(Arc::new(String::new()));
    let _dsp_handle = dsp::spawn_dsp_loop(
        Arc::clone(&wasapi_capture.state),
        Arc::clone(&control),
        frame_tx,
    );

    if let Err(err) = ws_server::run_server(control, frame_rx) {
        eprintln!("[main] WebSocket server exited with error: {err}");
        std::process::exit(1);
    }
}
