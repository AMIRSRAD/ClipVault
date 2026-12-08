import { Camera, CameraOff, Copy, FileUp, Maximize2, Pause, Play, RotateCcw, Save, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FountainEncoder } from "../vendor/qrtransfer/codec";
import {
  CALIBRATION_LEVELS,
  CALIBRATION_MS_PER_LEVEL,
  OpticReceiver,
  calibrationFrame,
  createDetector,
  drawFrame,
  humanSize,
  makeEncoder,
  packPayload,
  textPayload
} from "../lib/optic";
import type { OpticPayload, OpticReceived } from "../lib/optic";
import { saveBlobAs } from "../lib/saveFile";

type Mode = "send" | "receive";

/**
 * Optic: moves text or files between screens as an animated, fountain-coded QR stream
 * (the QRtransfer protocol by odcpw). Nothing touches the network; the screen is the wire.
 */
export function OpticPanel({
  initialPayload,
  onPayloadTaken,
  onToast
}: {
  initialPayload: OpticPayload | null;
  onPayloadTaken: () => void;
  onToast: (message: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("send");

  return (
    <section className="page">
      <div className="page-inner optic-page">
        <header className="page-header">
          <h1>Optic</h1>
          <p>Move text or a file to another screen as an animated QR stream, or receive one with this PC's camera. Nothing goes over the network.</p>
        </header>

        <div className="segmented optic-mode" role="tablist" aria-label="Optic mode">
          <button role="tab" aria-selected={mode === "send"} className={mode === "send" ? "on" : ""} onClick={() => setMode("send")}>
            Send
          </button>
          <button role="tab" aria-selected={mode === "receive"} className={mode === "receive" ? "on" : ""} onClick={() => setMode("receive")}>
            Receive
          </button>
        </div>

        {mode === "send" ? (
          <OpticSend initialPayload={initialPayload} onPayloadTaken={onPayloadTaken} />
        ) : (
          <OpticReceive onToast={onToast} />
        )}
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------- send

type Loaded = { payload: OpticPayload; container: Uint8Array; gzipped: boolean };

function OpticSend({ initialPayload, onPayloadTaken }: { initialPayload: OpticPayload | null; onPayloadTaken: () => void }) {
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [blockLen, setBlockLen] = useState(800);
  const [fps, setFps] = useState(15);
  const [tiles, setTiles] = useState(1);
  const [ecc, setEcc] = useState<"L" | "M">("L");
  const [playing, setPlaying] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [stats, setStats] = useState({ shown: 0, version: 0, seconds: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvases = useRef<HTMLCanvasElement[]>([]);
  const encoder = useRef<FountainEncoder | null>(null);
  const run = useRef({ seq: 0, shown: 0, startedAt: 0, version: 0, calibSession: 0, calibSeq: 0, calibStart: 0 });

  const load = useCallback(async (payload: OpticPayload) => {
    setPlaying(false);
    setCalibrating(false);
    const packed = await packPayload(payload);
    setLoaded({ payload, ...packed });
  }, []);

  useEffect(() => {
    if (!initialPayload) return;
    void load(initialPayload);
    onPayloadTaken();
  }, [initialPayload, load, onPayloadTaken]);

  // A new file or density means a new encoder, so the stream starts over.
  useEffect(() => {
    if (!loaded) {
      encoder.current = null;
      return;
    }
    try {
      encoder.current = makeEncoder(loaded.container, blockLen);
      setNotice(null);
    } catch {
      encoder.current = null;
      setNotice("Too large for this density. Raise the density.");
      setPlaying(false);
    }
    run.current.seq = 0;
  }, [loaded, blockLen]);

  const tileSize = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return 300;
    const width = stage.clientWidth - 24 - (tiles > 1 ? 12 : 0);
    const perTile = tiles > 1 ? width / 2 : width;
    const height = (document.fullscreenElement ? window.innerHeight : window.innerHeight * 0.62) * (tiles > 2 ? 0.48 : 1) - 24;
    return Math.max(120, Math.min(perTile, height));
  }, [tiles]);

  // Playback: one interval while playing, cleared whenever anything about the stream changes.
  useEffect(() => {
    if (!playing) return;
    const state = run.current;
    state.shown = 0;
    state.startedAt = performance.now();
    if (calibrating) {
      state.calibSession = crypto.getRandomValues(new Uint16Array(1))[0];
      state.calibSeq = 0;
      state.calibStart = performance.now();
    }

    const tick = () => {
      const size = tileSize();
      for (const canvas of canvases.current) {
        let frame: Uint8Array;
        if (calibrating) {
          const level = Math.floor((performance.now() - state.calibStart) / CALIBRATION_MS_PER_LEVEL);
          if (level >= CALIBRATION_LEVELS.length) {
            setPlaying(false);
            setCalibrating(false);
            setNotice("Calibration done. Set the density the receiver recommends, then press Start.");
            return;
          }
          frame = calibrationFrame(state.calibSession, state.calibSeq++, CALIBRATION_LEVELS[level]);
        } else if (encoder.current) {
          frame = encoder.current.frame(state.seq++);
        } else {
          return;
        }
        state.version = drawFrame(canvas, frame, ecc, size);
        state.shown += 1;
      }
      if (state.shown % 10 < canvases.current.length) {
        setStats({ shown: state.shown, version: state.version, seconds: (performance.now() - state.startedAt) / 1000 });
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000 / fps);
    // Hidden windows don't need a stream, and ClipVault keeps nothing running while hidden.
    const onVisibility = () => document.hidden && setPlaying(false);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [playing, calibrating, fps, ecc, tiles, tileSize]);

  // Show the first frame as soon as something is loaded, so the stage never looks empty.
  useEffect(() => {
    if (playing || !encoder.current) return;
    const size = tileSize();
    canvases.current.forEach((canvas, index) => {
      if (encoder.current) run.current.version = drawFrame(canvas, encoder.current.frame(index), ecc, size);
    });
    setStats((current) => ({ ...current, version: run.current.version }));
  }, [loaded, blockLen, ecc, tiles, playing, tileSize]);

  function loadFile(file: File | undefined) {
    if (!file) return;
    void file.arrayBuffer().then((buffer) => load({ name: file.name || "file", type: file.type, bytes: new Uint8Array(buffer) }));
  }

  function clear() {
    setPlaying(false);
    setCalibrating(false);
    setLoaded(null);
    setNotice(null);
    setStats({ shown: 0, version: 0, seconds: 0 });
  }

  const k = encoder.current?.k ?? 0;
  const frameBytes = encoder.current?.blockLen ?? blockLen;
  const bestCase = k / (fps * tiles);
  const showStage = Boolean(loaded) || calibrating;

  return (
    <div
      className={`optic-send${dragging ? " dragging" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        loadFile(event.dataTransfer.files[0]);
      }}
    >
      <div className="settings-card">
        <div className="extract-pad extract-tool">
          <textarea
            className="input textarea"
            rows={3}
            value={text}
            placeholder="Type or paste text to send, or drop a file anywhere here"
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const file = event.clipboardData.files[0];
              if (file) {
                event.preventDefault();
                loadFile(file);
              }
            }}
          />
          <div className="row-actions">
            <button className="button accent small" disabled={!text} onClick={() => void load(textPayload(text))}>
              Send text
            </button>
            <label className="button small file-button">
              <FileUp size={14} />
              Choose file…
              <input
                type="file"
                onChange={(event) => {
                  loadFile(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
            </label>
            <button
              className="button subtle small"
              title="Streams test frames at several densities so the receiver can recommend one"
              onClick={() => {
                const stopping = calibrating && playing;
                setCalibrating(!stopping);
                setPlaying(!stopping);
                setNotice(null);
              }}
            >
              {calibrating && playing ? "Stop calibration" : "Calibrate"}
            </button>
          </div>
        </div>
      </div>

      {loaded && (
        <div className="optic-file">
          <div>
            <strong>{loaded.payload.name}</strong>
            <span>
              {humanSize(loaded.payload.bytes.length)}
              {loaded.gzipped && ` → ${humanSize(loaded.container.length)} compressed`}
              {k > 0 && ` · ${k} ${k === 1 ? "block" : "blocks"}`}
            </span>
          </div>
          <button className="icon-button" onClick={clear} title="Clear" aria-label="Clear">
            <X size={15} />
          </button>
        </div>
      )}

      {showStage && (
        <>
          <div className="optic-controls">
            <label className="optic-range">
              <span>
                Density <output>{blockLen} B</output>
              </span>
              <input type="range" min={200} max={1700} step={50} value={blockLen} onChange={(event) => setBlockLen(Number(event.target.value))} />
            </label>
            <label className="optic-range">
              <span>
                Speed <output>{fps} fps</output>
              </span>
              <input type="range" min={5} max={30} step={1} value={fps} onChange={(event) => setFps(Number(event.target.value))} />
            </label>
            <label className="optic-select">
              <span>Tiles</span>
              <select className="input" value={tiles} onChange={(event) => setTiles(Number(event.target.value))}>
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={4}>4</option>
              </select>
            </label>
            <label className="optic-select">
              <span>Error correction</span>
              <select className="input" value={ecc} onChange={(event) => setEcc(event.target.value as "L" | "M")}>
                <option value="L">Low (faster)</option>
                <option value="M">Medium (sturdier)</option>
              </select>
            </label>
          </div>

          <div className="row-actions optic-actions">
            {loaded && (
              <button
                className="button accent"
                disabled={!encoder.current}
                onClick={() => {
                  setCalibrating(false);
                  setPlaying(!playing || calibrating);
                }}
              >
                {playing && !calibrating ? <Pause size={15} /> : <Play size={15} />}
                {playing && !calibrating ? "Pause" : "Start"}
              </button>
            )}
            <button className="button subtle" onClick={() => void stageRef.current?.requestFullscreen?.()}>
              <Maximize2 size={15} />
              Full screen
            </button>
            <span className="optic-stats">
              {calibrating ? (
                "Calibrating… watch the receiver"
              ) : (
                <>
                  {stats.version > 0 && `QR v${stats.version} · `}
                  {humanSize(frameBytes * fps * tiles)}/s raw · best case ~{bestCase < 60 ? `${bestCase.toFixed(1)} s` : `${(bestCase / 60).toFixed(1)} min`}
                  {playing && ` · ${stats.shown} frames in ${stats.seconds.toFixed(0)} s`}
                </>
              )}
            </span>
          </div>
          {notice && <p className="setting-description optic-notice">{notice}</p>}

          <div ref={stageRef} className={`optic-stage tiles-${tiles}`} onDoubleClick={() => document.fullscreenElement && void document.exitFullscreen()}>
            {Array.from({ length: tiles }, (_, index) => (
              <canvas
                key={`${tiles}-${index}`}
                ref={(canvas) => {
                  if (canvas) canvases.current[index] = canvas;
                  canvases.current.length = tiles;
                }}
              />
            ))}
          </div>
          <p className="setting-description">
            Point the receiver at this screen: another ClipVault's Optic tab, or the QRtransfer receiver on a phone. Missed frames only cost time; the stream keeps
            going until the receiver has enough.
          </p>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ receive

function OpticReceive({ onToast }: { onToast: (message: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const receiver = useRef(new OpticReceiver());
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState<string>("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [engine, setEngine] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ solved: 0, k: 0, rate: 0, scanFps: 0 });
  const [calibration, setCalibration] = useState<{ blockLen: number; rate: number; caught: number } | null>(null);
  const [received, setReceived] = useState<(OpticReceived & { text: string | null; seconds: number }) | null>(null);

  const refreshCameras = useCallback(async () => {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
      setCameras(devices);
    } catch {
      setCameras([]);
    }
  }, []);

  useEffect(() => {
    void refreshCameras();
  }, [refreshCameras]);

  const stop = useCallback(() => {
    setStream((current) => {
      current?.getTracks().forEach((track) => track.stop());
      return null;
    });
  }, []);

  // Always release the camera when leaving the page or the window is hidden.
  useEffect(() => {
    const onVisibility = () => document.hidden && stop();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [stop]);

  async function start() {
    setError(null);
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: cameraId ? { deviceId: { exact: cameraId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
      setStream(media);
      void refreshCameras();
    } catch (cause) {
      const name = cause instanceof DOMException ? cause.name : "";
      setError(
        name === "NotFoundError" || name === "OverconstrainedError"
          ? "No camera found."
          : name === "NotAllowedError"
            ? "Camera access was blocked. Allow it in Windows Settings → Privacy & security → Camera."
            : "Couldn't start the camera."
      );
    }
  }

  // Scan loop: runs only while the camera is on and nothing has been received yet.
  useEffect(() => {
    const video = videoRef.current;
    if (!stream || !video || received) return;
    let active = true;
    let handle = 0;
    let lastUi = 0;
    let scans = 0;
    let windowStart = performance.now();
    let scanFps = 0;
    video.srcObject = stream;
    void video.play().catch(() => undefined);

    void createDetector().then(({ detect, engine: name }) => {
      if (!active) return;
      setEngine(name);
      const step = async () => {
        if (!active) return;
        try {
          for (const text of await detect(video)) {
            const status = receiver.current.push(text);
            if (status === "calibration") setCalibration(receiver.current.bestDensity());
            if (status === "done") {
              active = false;
              const seconds = (performance.now() - receiver.current.firstFrameAt) / 1000;
              const file = await receiver.current.finish();
              if (!file) {
                setError("The received data was damaged. Try again.");
                receiver.current.reset();
                active = true;
                break;
              }
              const isText = file.type.startsWith("text/") && file.blob.size <= 1024 * 1024;
              setReceived({ ...file, text: isText ? await file.blob.text() : null, seconds });
              stop();
              return;
            }
          }
        } catch {
          // a bad frame is not fatal
        }
        scans += 1;
        const now = performance.now();
        if (now - windowStart > 1000) {
          scanFps = scans / ((now - windowStart) / 1000);
          scans = 0;
          windowStart = now;
        }
        if (now - lastUi > 150) {
          lastUi = now;
          const { decoder, firstFrameAt } = receiver.current;
          const elapsed = firstFrameAt ? (now - firstFrameAt) / 1000 : 0;
          setProgress({ solved: decoder.solvedCount, k: decoder.k, rate: elapsed > 0.3 ? (decoder.solvedCount * decoder.blockLen) / elapsed : 0, scanFps });
        }
        if (!active) return;
        if ("requestVideoFrameCallback" in video) handle = video.requestVideoFrameCallback(() => void step());
        else handle = requestAnimationFrame(() => void step());
      };
      void step();
    });

    return () => {
      active = false;
      if ("cancelVideoFrameCallback" in video) video.cancelVideoFrameCallback(handle);
      cancelAnimationFrame(handle);
    };
  }, [stream, received, stop]);

  function again() {
    receiver.current.reset();
    setReceived(null);
    setCalibration(null);
    setProgress({ solved: 0, k: 0, rate: 0, scanFps: 0 });
  }

  const percent = progress.k ? progress.solved / progress.k : 0;

  return (
    <div className="optic-receive">
      {!received && (
        <div className="row-actions optic-actions">
          {cameras.length > 1 && (
            <select className="input" value={cameraId} onChange={(event) => setCameraId(event.target.value)} aria-label="Camera">
              <option value="">Default camera</option>
              {cameras.map((camera, index) => (
                <option key={camera.deviceId || index} value={camera.deviceId}>
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
          )}
          {stream ? (
            <button className="button" onClick={stop}>
              <CameraOff size={15} />
              Stop camera
            </button>
          ) : (
            <button className="button accent" onClick={() => void start()}>
              <Camera size={15} />
              Start camera
            </button>
          )}
          {stream && (
            <span className="optic-stats">
              {progress.k ? `Receiving ${progress.solved} / ${progress.k} blocks · ${humanSize(progress.rate)}/s` : "Point the camera at the QR stream"}
              {engine && ` · ${engine}, ${progress.scanFps.toFixed(0)} scans/s`}
            </span>
          )}
        </div>
      )}
      {error && <p className="setting-description optic-notice">{error}</p>}

      {stream && !received && (
        <>
          <div className="optic-progress" aria-hidden={!progress.k}>
            <div style={{ width: `${(percent * 100).toFixed(1)}%` }} />
          </div>
          <video ref={videoRef} className="optic-video" muted playsInline />
          {calibration && calibration.rate > 0 && (
            <p className="setting-description">
              Calibrating: best so far is density <strong>{calibration.blockLen}</strong> ({humanSize(calibration.rate)}/s, {Math.round(calibration.caught * 100)}% of frames
              caught). Set that on the sender.
            </p>
          )}
        </>
      )}
      {!stream && !received && (
        <p className="setting-description">
          Start the camera and point it at a sending screen: another ClipVault's Optic tab or the QRtransfer sender. The camera turns off when you leave this page.
        </p>
      )}

      {received && (
        <div className="settings-card">
          <div className="extract-pad extract-tool">
            <div className="optic-file plain">
              <div>
                <strong>{received.name}</strong>
                <span>
                  {humanSize(received.blob.size)} in {received.seconds.toFixed(1)} s
                  {received.hashOk === true && " · checksum OK"}
                  {received.hashOk === false && " · checksum mismatch"}
                </span>
              </div>
            </div>
            {received.text !== null && <pre className="extract-text optic-text">{received.text}</pre>}
            <div className="row-actions">
              {received.text !== null && (
                <button
                  className="button accent small"
                  onClick={async () => {
                    await navigator.clipboard?.writeText(received.text ?? "");
                    onToast("Copied");
                  }}
                >
                  <Copy size={13} />
                  Copy
                </button>
              )}
              <button
                className="button small"
                onClick={async () => {
                  const dot = received.name.lastIndexOf(".");
                  const saved = await saveBlobAs(received.blob, received.name, "Received file", dot > 0 ? received.name.slice(dot) : ".bin");
                  if (saved) onToast("Saved");
                }}
              >
                <Save size={13} />
                Save as…
              </button>
              <button className="button subtle small" onClick={again}>
                <RotateCcw size={13} />
                Receive another
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
