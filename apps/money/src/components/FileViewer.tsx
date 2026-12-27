import { useCallback, useEffect, useRef, useState } from "react";
import { deleteAttachment, listAttachments, type Attachment, type Db } from "@money/db";
import { inTauri, onMobile } from "../db.ts";
import { ensureFile } from "../files.ts";
import { billPdf, isBillImage, openBillPdf } from "../bills/files.ts";
import { storeFor, syncFolder } from "../sync.ts";
import { t, tError } from "../i18n/index.ts";
import { ConfirmDialog, Modal } from "./Modal.tsx";
import "./FileViewer.css";

let show: ((path: string) => void) | null = null;

/** Opens a saved bill or receipt photo (its path in the database) over the screen. */
export const viewFile = (path: string): void => show?.(path);

/** Shows the files opened with viewFile; one in the app. */
export function FileViewerHost({ db, dbPath, onChanged }: { db: Db; dbPath: string; onChanged: () => void }) {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    show = setPath;
    return () => {
      show = null;
    };
  }, []);
  return path ? <FileViewer key={path} db={db} dbPath={dbPath} path={path} onClose={() => setPath(null)} onChanged={onChanged} /> : null;
}

/**
 * A bill (PDF) or photo drawn in the app: on a phone there is no other viewer, and a protected
 * file is then never written out readable. Fetched from the sync folder when it is not here yet.
 */
function FileViewer({ db, dbPath, path, onClose, onChanged }: {
  db: Db; dbPath: string; path: string; onClose: () => void; onChanged: () => void;
}) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A receipt photo of an expense can be removed here; a bill from mail or added by hand stays with its row. */
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [removing, setRemoving] = useState(false);
  const image = isBillImage(path);
  const fail = useCallback((e: unknown) => setError(tError(e)), []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const dir = syncFolder(dbPath);
      await ensureFile(db, dbPath, path, dir ? storeFor(dir) : null);
      const b = await billPdf(dbPath, path);
      if (alive) setBytes(b);
    })().catch((e) => alive && fail(e));
    void listAttachments(db).then((all) => alive && setAttachment([...all.values()].flat().find((a) => a.filePath === path) ?? null), () => undefined);
    return () => {
      alive = false;
    };
  }, [db, dbPath, path, fail]);

  return (
    <Modal title={image ? t("Fotografija računa") : t("Račun")} onClose={onClose} width={900}>
      <div className="file-view">
        {error ? <p className="form-error">{error}</p>
          : !bytes ? <p className="muted">{t("Otvaram račun…")}</p>
          : image ? <ImageView bytes={bytes} onError={fail} />
          : <PdfView bytes={bytes} onError={fail} />}
      </div>
      <div className="modal-actions">
        {attachment && <button className="btn danger-outline" onClick={() => setRemoving(true)}>{t("Ukloni fotografiju")}</button>}
        <span className="spacer" />
        {inTauri && !onMobile && bytes && (
          <button className="btn" onClick={() => void openBillPdf(dbPath, path).catch(fail)}>{t("Otvori u drugom programu")}</button>
        )}
        <button className="btn primary" onClick={onClose}>{t("Zatvori")}</button>
      </div>
      {removing && attachment && (
        <ConfirmDialog title={t("Ukloni fotografiju")} message={t("Fotografija će se maknuti s ove transakcije na svim uređajima. Transakcija ostaje.")}
          confirmLabel={t("Ukloni")} onCancel={() => setRemoving(false)}
          onConfirm={() => void deleteAttachment(db, attachment.id).then(() => {
            onChanged();
            onClose();
          }, fail)} />
      )}
    </Modal>
  );
}

interface ViewProps { bytes: Uint8Array; onError: (e: unknown) => void }

function ImageView({ bytes, onError }: ViewProps) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([bytes.slice()]));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [bytes]);
  return url ? <img src={url} alt={t("Fotografija računa")} onError={() => onError(new Error("Slika se ne može otvoriti."))} /> : null;
}

function PdfView({ bytes, onError }: ViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stop = new AbortController();
    // pdf.js loads only when there is a PDF to show.
    void import("../bills/pdf.ts").then(({ drawPdf }) => drawPdf(bytes, ref.current!, stop.signal))
      .catch((e) => !stop.signal.aborted && onError(e));
    return () => stop.abort();
  }, [bytes, onError]);
  return <div ref={ref} className="pdf-pages" />;
}
