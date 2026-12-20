import { Copy, FileUp, RefreshCw, Save, X } from "lucide-react";
import { useState } from "react";
import { shareMake, shareMakeFile } from "../api";
import { humanSize } from "../lib/optic";
import { base64ToBlob, saveBlobAs } from "../lib/saveFile";
import type { ShareLook } from "../types";
import { LookPicker } from "./SettingsPanel";

const MAX_FILE_BYTES = 8 * 1024 * 1024;

type Source = { kind: "text"; text: string } | { kind: "file"; name: string; mime: string; size: number; base64: string };
type Output = { code: string | null; png: string | null; size: { width: number; height: number } | null };

/** Turns text or a file into a share picture (and text into a share code too). */
export function EncryptPanel({ defaultLook, onToast }: { defaultLook: ShareLook; onToast: (message: string) => void }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<Extract<Source, { kind: "file" }> | null>(null);
  const [look, setLook] = useState<ShareLook>(defaultLook);
  const [output, setOutput] = useState<Output | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  function loadFile(picked: File | undefined) {
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) {
      onToast("Files up to 8 MB can be turned into a picture");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      setFile({ kind: "file", name: picked.name || "file", mime: picked.type, size: picked.size, base64: data.slice(data.indexOf(",") + 1) });
      setOutput(null);
    };
    reader.readAsDataURL(picked);
  }

  async function make(chosenLook = look) {
    setBusy(true);
    try {
      if (file) {
        const made = await shareMakeFile(file.name, file.mime, file.base64, chosenLook);
        setOutput({ code: null, png: made.pngBase64, size: null });
      } else {
        const [code, picture] = await Promise.all([shareMake(text, false), shareMake(text, true, chosenLook)]);
        setOutput({ code: code.text, png: picture.pngBase64, size: null });
      }
    } catch (error) {
      onToast(typeof error === "string" ? error : "Couldn't make the picture");
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setText("");
    setFile(null);
    setOutput(null);
  }

  const pngBlob = () => (output?.png ? base64ToBlob(output.png, "image/png") : null);
  const baseName = file ? file.name.replace(/\.[^.]+$/, "") || "file" : "picture";
  const ready = file !== null || text.length > 0;

  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-header">
          <h1>Encrypt</h1>
          <p>Turn text or a file into an ordinary-looking picture that any ClipVault can open with Extract. Text also gets a share code.</p>
        </header>

        <div
          className={`settings-card${dragging ? " drop-target" : ""}`}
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
          <div className="extract-pad extract-tool">
            {file ? (
              <div className="optic-file">
                <div>
                  <strong>{file.name}</strong>
                  <span>{humanSize(file.size)}</span>
                </div>
                <button
                  className="icon-button"
                  onClick={() => {
                    setFile(null);
                    setOutput(null);
                  }}
                  title="Remove file"
                  aria-label="Remove file"
                >
                  <X size={15} />
                </button>
              </div>
            ) : (
              <textarea
                className="input textarea"
                rows={4}
                value={text}
                placeholder="Type or paste text, or drop a file here"
                onChange={(event) => {
                  setText(event.target.value);
                  setOutput(null);
                }}
                onPaste={(event) => {
                  const pasted = event.clipboardData.files[0];
                  if (pasted) {
                    event.preventDefault();
                    loadFile(pasted);
                  }
                }}
              />
            )}
            <div className="row-actions encrypt-actions">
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
              <LookPicker
                value={look}
                onChange={(value) => {
                  setLook(value);
                  if (output) void make(value);
                }}
              />
              <button className="button accent small" onClick={() => void make()} disabled={busy || !ready}>
                {busy ? "Working…" : "Encrypt"}
              </button>
              {(ready || output) && (
                <button className="button subtle small" onClick={clear}>
                  Clear
                </button>
              )}
            </div>
            <span className="setting-description">
              Files up to 8 MB. Send the PNG as a file: screenshots, JPEG, and apps that compress pictures destroy the hidden data.
            </span>
          </div>
        </div>

        {output && (
          <div className="settings-card encrypt-output">
            <div className="extract-pad extract-tool">
              {output.png && (
                <>
                  <div className="encrypt-preview">
                    <img
                      src={`data:image/png;base64,${output.png}`}
                      alt="Share picture"
                      onLoad={(event) => {
                        const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
                        setOutput((current) => (current ? { ...current, size: { width, height } } : current));
                      }}
                    />
                  </div>
                  <span className="setting-description">
                    {output.size && `${output.size.width} × ${output.size.height} PNG · `}
                    {file ? "Opens in ClipVault 1.9.0 or later." : "Opens in ClipVault 1.5.0 or later."}
                  </span>
                  <div className="row-actions">
                    <button
                      className="button accent small"
                      onClick={async () => {
                        const blob = pngBlob();
                        if (!blob) return;
                        const saved = await saveBlobAs(blob, `${baseName}.png`, "PNG image", ".png");
                        if (saved) onToast("Picture saved");
                      }}
                    >
                      <Save size={13} />
                      Save as…
                    </button>
                    <button
                      className="button small"
                      onClick={async () => {
                        const blob = pngBlob();
                        if (!blob) return;
                        try {
                          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                          onToast("Picture copied");
                        } catch {
                          onToast("Couldn't copy the picture. Use Save as… instead.");
                        }
                      }}
                    >
                      <Copy size={13} />
                      Copy picture
                    </button>
                    <button className="button subtle small" onClick={() => void make()} disabled={busy} title="Same content, a new picture">
                      <RefreshCw size={13} />
                      New look
                    </button>
                  </div>
                </>
              )}
              {output.code && (
                <div className="ocr-block extract-result">
                  <pre className="extract-text encrypt-code">{output.code}</pre>
                  <div className="row-actions">
                    <button
                      className="button subtle small"
                      onClick={async () => {
                        await navigator.clipboard?.writeText(output.code ?? "");
                        onToast("Code copied");
                      }}
                    >
                      <Copy size={13} />
                      Copy code
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
