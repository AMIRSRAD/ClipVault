import { Copy, Save } from "lucide-react";
import { useState } from "react";
import { shareExtract } from "../api";
import { saveBlobAs } from "../lib/saveFile";

/** A full page, reachable only through a tab that exists after the unlock sequence is typed. */
export function ExtractPanel({ onToast }: { onToast: (message: string) => void }) {
  const [text, setText] = useState("");
  const [image, setImage] = useState<{ name: string; base64: string } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(false);

  function loadImage(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      setImage({ name: file.name || "pasted image", base64: data.slice(data.indexOf(",") + 1) });
      setResult(null);
      setEmpty(false);
    };
    reader.readAsDataURL(file);
  }

  async function extract() {
    setBusy(true);
    setEmpty(false);
    try {
      const found = await shareExtract({ text: text.trim() || undefined, imageBase64: image?.base64 });
      setResult(found);
      setEmpty(found === null);
    } catch (error) {
      onToast(typeof error === "string" ? error : "Couldn't read that");
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setText("");
    setImage(null);
    setResult(null);
    setEmpty(false);
  }

  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-header">
          <h1>Extract</h1>
          <p>Paste a code or an image (Ctrl+V), or choose an image file, then press Extract.</p>
        </header>

        <div className="settings-card">
          <div className="extract-pad extract-tool">
            <textarea
              className="input textarea"
              rows={4}
              value={text}
              placeholder="Paste a code or an image here"
              onChange={(event) => {
                setText(event.target.value);
                setResult(null);
                setEmpty(false);
              }}
              onPaste={(event) => {
                const file = [...event.clipboardData.files].find((candidate) => candidate.type.startsWith("image/"));
                if (file) {
                  event.preventDefault();
                  loadImage(file);
                }
              }}
            />
            <div className="row-actions">
              <label className="button small file-button">
                Choose image…
                <input
                  type="file"
                  accept="image/png"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) loadImage(file);
                    event.currentTarget.value = "";
                  }}
                />
              </label>
              {image && <span className="extract-file">{image.name}</span>}
              <button className="button accent small" onClick={extract} disabled={busy || (!text.trim() && !image)}>
                {busy ? "Working…" : "Extract"}
              </button>
              {(text || image || result !== null) && (
                <button className="button subtle small" onClick={clear}>
                  Clear
                </button>
              )}
            </div>
            {empty && <span className="setting-description">Nothing found. JPEG copies and screenshots lose the data, so use the original PNG.</span>}
            {result !== null && (
              <div className="ocr-block extract-result">
                <pre className="extract-text">{result}</pre>
                <div className="row-actions">
                  <button
                    className="button subtle small"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(result);
                      onToast("Copied");
                    }}
                  >
                    <Copy size={13} />
                    Copy
                  </button>
                  <button
                    className="button subtle small"
                    onClick={async () => {
                      const saved = await saveBlobAs(new Blob([result], { type: "text/plain" }), "extracted.txt", "Text file", ".txt");
                      if (saved) onToast("Saved");
                    }}
                  >
                    <Save size={13} />
                    Save as…
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
