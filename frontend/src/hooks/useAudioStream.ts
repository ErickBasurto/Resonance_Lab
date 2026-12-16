import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { AudioFrame, ClientCommand } from '../types/audio';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface AudioStreamResult {
  frameRef: RefObject<AudioFrame | null>;
  uiFrame: AudioFrame | null;
  connectionState: ConnectionState;
  fps: number;
  sendCommand: (cmd: ClientCommand) => void;
}

const WS_URL = 'ws://127.0.0.1:9001';
const UI_THROTTLE_MS = 66; // ~15 Hz React state cadence
const FPS_WINDOW_MS = 1000;
const MIN_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 5000;

export function useAudioStream(): AudioStreamResult {
  const frameRef = useRef<AudioFrame | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backoffMsRef = useRef<number>(MIN_RECONNECT_MS);
  const unmountedRef = useRef<boolean>(false);

  const [uiFrame, setUiFrame] = useState<AudioFrame | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [fps, setFps] = useState<number>(0);

  const lastUiUpdateRef = useRef<number>(0);
  const fpsCounterRef = useRef<number>(0);
  const fpsWindowStartRef = useRef<number>(0);

  const sendCommand = useCallback((cmd: ClientCommand) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;

    const clearReconnectTimer = () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const connect = () => {
      if (unmountedRef.current) return;

      clearReconnectTimer();
      setConnectionState('connecting');

      let socket: WebSocket;
      try {
        socket = new WebSocket(WS_URL);
      } catch {
        scheduleReconnect();
        return;
      }

      wsRef.current = socket;

      socket.onopen = () => {
        if (unmountedRef.current) {
          socket.close();
          return;
        }
        backoffMsRef.current = MIN_RECONNECT_MS;
        fpsCounterRef.current = 0;
        fpsWindowStartRef.current = performance.now();
        setConnectionState('connected');
      };

      socket.onmessage = (event: MessageEvent) => {
        if (unmountedRef.current || typeof event.data !== 'string') return;

        let parsed: AudioFrame;
        try {
          parsed = JSON.parse(event.data) as AudioFrame;
        } catch {
          return;
        }

        frameRef.current = parsed;

        const now = performance.now();
        fpsCounterRef.current += 1;

        if (fpsWindowStartRef.current === 0) {
          fpsWindowStartRef.current = now;
        } else {
          const elapsed = now - fpsWindowStartRef.current;
          if (elapsed >= FPS_WINDOW_MS) {
            const measured = Math.round((fpsCounterRef.current * 1000) / elapsed);
            setFps(measured);
            fpsCounterRef.current = 0;
            fpsWindowStartRef.current = now;
          }
        }

        if (now - lastUiUpdateRef.current >= UI_THROTTLE_MS) {
          lastUiUpdateRef.current = now;
          setUiFrame(parsed);
        }
      };

      socket.onerror = () => {
        // onclose fires immediately after onerror in standard WebSocket lifecycle
      };

      socket.onclose = () => {
        if (wsRef.current === socket) {
          wsRef.current = null;
        }
        if (unmountedRef.current) return;
        setConnectionState('disconnected');
        setFps(0);
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (unmountedRef.current) return;
      clearReconnectTimer();
      const delay = backoffMsRef.current;
      backoffMsRef.current = Math.min(MAX_RECONNECT_MS, Math.round(delay * 1.5));
      reconnectTimerRef.current = window.setTimeout(() => {
        connect();
      }, delay);
    };

    connect();

    return () => {
      unmountedRef.current = true;
      clearReconnectTimer();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      }
    };
  }, []);

  return {
    frameRef,
    uiFrame,
    connectionState,
    fps,
    sendCommand,
  };
}
