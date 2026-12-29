import { useCallback, useEffect, useState, type FormEvent } from "react";
import { admin, ApiError, type AdminCamera, type AdminList } from "../api";
import { Icon } from "./Icon";

interface Props {
  groups: string[];
  onNotice: (message: string) => void;
  /** Daftar kamera berubah di server. */
  onChanged: () => void;
}

type Access = "loading" | "disabled" | "locked" | "open";

export function ManageView({ groups, onNotice, onChanged }: Props) {
  const [access, setAccess] = useState<Access>("loading");
  const [cameras, setCameras] = useState<AdminCamera[]>([]);
  const [editing, setEditing] = useState<AdminCamera | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Jalankan permintaan admin; mengembalikan true bila berhasil. */
  const run = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setAccess("locked");
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const loadList = useCallback(async () => {
    setCameras((await admin.list()).cameras);
    setAccess("open");
  }, []);

  useEffect(() => {
    void run(async () => {
      const state = await admin.state();
      if (!state.enabled) setAccess("disabled");
      else if (!state.unlocked) setAccess("locked");
      else await loadList();
    });
  }, [run, loadList]);

  const apply = (request: () => Promise<AdminList>, notice: string) =>
    run(async () => {
      const result = await request();
      setCameras(result.cameras);
      onNotice(result.warning ?? notice);
      onChanged();
    });

  const move = (index: number, offset: 1 | -1) => {
    const ids = cameras.map((c) => c.id);
    [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
    void apply(() => admin.reorder(ids), "Urutan disimpan");
  };

  const banner = error && (
    <div className="banner" role="alert">
      {error}
    </div>
  );

  if (access === "loading") return <section className="page">{banner ?? <p>Memuat…</p>}</section>;

  if (access === "disabled") {
    return (
      <section className="page">
        <h2>Kelola kamera</h2>
        <p className="note">
          Menu ini belum aktif. Isi <code>ADMIN_PASSWORD</code> di file <code>.env</code> server
          (berbeda dari password dashboard), lalu jalankan <code>docker compose up -d</code>.
        </p>
      </section>
    );
  }

  if (access === "locked") {
    return (
      <section className="page">
        <form
          className="unlock"
          onSubmit={(event) => {
            event.preventDefault();
            const password = String(new FormData(event.currentTarget).get("password"));
            void run(async () => {
              await admin.unlock(password);
              await loadList();
            });
          }}
        >
          <h2>Kelola kamera</h2>
          <p className="note">Masukkan password admin. Akses terbuka selama 30 menit.</p>
          <label>
            Password admin
            <input id="admin-password" name="password" type="password" autoComplete="off" required autoFocus />
          </label>
          {banner}
          <button type="submit" className="primary" disabled={busy}>
            Buka
          </button>
        </form>
      </section>
    );
  }

  if (editing) {
    return (
      <section className="page">
        <CameraForm
          key={editing === "new" ? "new" : editing.id}
          camera={editing === "new" ? null : editing}
          groups={groups}
          busy={busy}
          error={error}
          onCancel={() => {
            setEditing(null);
            setError(null);
          }}
          onSubmit={async (fields) => {
            const id = editing === "new" ? null : editing.id;
            if (await apply(() => admin.save(id, fields), `${fields.name} disimpan`)) setEditing(null);
          }}
          onDelete={async () => {
            if (editing === "new") return;
            const question = `Hapus ${editing.name}? Riwayat dan laporannya tidak akan tampil lagi.`;
            if (!window.confirm(question)) return;
            if (await apply(() => admin.remove(editing.id), `${editing.name} dihapus`)) setEditing(null);
          }}
        />
      </section>
    );
  }

  return (
    <section className="page">
      <header className="page-head">
        <h2>Kelola kamera</h2>
        <div className="controls">
          <button
            type="button"
            onClick={() =>
              void run(async () => {
                await admin.lock();
                setAccess("locked");
              })
            }
          >
            Kunci
          </button>
          <button type="button" className="primary" onClick={() => setEditing("new")}>
            <Icon name="plus" />
            Tambah kamera
          </button>
        </div>
      </header>
      {banner}
      <ol className="manage-list">
        {cameras.map((camera, index) => (
          <li key={camera.id} data-off={!camera.enabled}>
            <button
              type="button"
              aria-label={`Naikkan ${camera.name}`}
              disabled={busy || index === 0}
              onClick={() => move(index, -1)}
            >
              <Icon name="up" />
            </button>
            <button
              type="button"
              aria-label={`Turunkan ${camera.name}`}
              disabled={busy || index === cameras.length - 1}
              onClick={() => move(index, 1)}
            >
              <Icon name="down" />
            </button>
            <span className="manage-name">
              <b>{camera.name}</b>
              <small>
                {[camera.ip, camera.group, !camera.enabled && "nonaktif"].filter(Boolean).join(" · ")}
              </small>
            </span>
            <button type="button" onClick={() => setEditing(camera)}>
              Ubah
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface FormProps {
  camera: AdminCamera | null;
  groups: string[];
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (fields: Record<string, unknown>) => void;
  onDelete: () => void;
}

function CameraForm({ camera, groups, busy, error, onCancel, onSubmit, onDelete }: FormProps) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const fields: Record<string, unknown> = { enabled: data.has("enabled") };
    // null menghapus nilai, sehingga server memakai nilai bawaannya.
    for (const name of ["name", "group", "ip", "mainPath", "subPath", "username"]) {
      fields[name] = text(name) || null;
    }
    for (const name of ["rtspPort", "nvrChannel"]) {
      fields[name] = text(name) ? Number(text(name)) : null;
    }
    const password = String(data.get("password") ?? "");
    // Tanpa akun khusus, password khusus juga tidak berlaku.
    if (!fields.username) fields.password = null;
    else if (password) fields.password = password;
    onSubmit(fields);
  };

  return (
    <form className="camera-form" onSubmit={submit}>
      <h2>{camera ? `Ubah ${camera.name}` : "Tambah kamera"}</h2>
      <label>
        Nama
        <input id="cam-name" name="name" defaultValue={camera?.name} maxLength={80} required autoFocus />
      </label>
      <label>
        Lokasi
        <input id="cam-group" name="group" defaultValue={camera?.group ?? ""} maxLength={60} list="group-names" />
        <datalist id="group-names">
          {groups.map((group) => (
            <option key={group} value={group} />
          ))}
        </datalist>
      </label>
      <label>
        Alamat IP
        <input id="cam-ip" name="ip" defaultValue={camera?.ip} placeholder="10.10.17.20" required />
      </label>
      <label>
        Channel NVR
        <input id="cam-nvr" name="nvrChannel" type="number" min={1} max={256} defaultValue={camera?.nvrChannel} />
        <small>Kosongkan untuk mencocokkan otomatis lewat IP.</small>
      </label>
      <label className="check">
        <input
          id="cam-enabled"
          name="enabled"
          type="checkbox"
          defaultChecked={camera?.enabled ?? true}
        />
        Tampilkan di dashboard
      </label>
      <details>
        <summary>Akun khusus dan pengaturan RTSP</summary>
        <label>
          Username kamera
          <input id="cam-username" name="username" defaultValue={camera?.username} autoComplete="off" />
          <small>Kosongkan untuk memakai akun kamera bersama dari server.</small>
        </label>
        <label>
          Password kamera
          <input id="cam-password" name="password" type="password" autoComplete="new-password" />
          {camera?.hasPassword && <small>Sudah tersimpan. Isi hanya bila ingin mengganti.</small>}
        </label>
        <label>
          Port RTSP
          <input id="cam-port" name="rtspPort" type="number" min={1} max={65535} defaultValue={camera?.rtspPort ?? 554} />
        </label>
        <label>
          Path stream utama
          <input id="cam-main" name="mainPath" defaultValue={camera?.mainPath ?? "/Streaming/Channels/101"} />
        </label>
        <label>
          Path sub-stream
          <input id="cam-sub" name="subPath" defaultValue={camera?.subPath ?? "/Streaming/Channels/102"} />
        </label>
      </details>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
      <div className="controls">
        <button type="submit" className="primary" disabled={busy}>
          Simpan
        </button>
        <button type="button" onClick={onCancel}>
          Batal
        </button>
        <span className="spacer" />
        {camera && (
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>
            Hapus kamera
          </button>
        )}
      </div>
    </form>
  );
}
