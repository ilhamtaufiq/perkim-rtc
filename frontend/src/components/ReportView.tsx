import { useEffect, useState } from "react";
import { fetchReport, type Report } from "../api";
import { exportReportCsv } from "../lib/capture";
import { formatDuration, formatFull } from "../lib/format";

const monthName = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const thisMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
};

/** Dibulatkan ke bawah, supaya 99,999% tidak tampil sebagai 100%. */
const percent = (value: number | null) =>
  value === null ? "–" : `${(Math.floor(value * 100) / 100).toLocaleString("id-ID")}%`;

const level = (value: number | null) =>
  value === null ? "none" : value >= 99 ? "good" : value >= 90 ? "fair" : "poor";

export function ReportView() {
  const [month, setMonth] = useState(thisMonth);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchReport(month).then(
      (data) => !cancelled && setReport(data),
      (err: Error) => !cancelled && setError(err.message),
    );
    return () => {
      cancelled = true;
    };
  }, [month]);

  const rows = (report?.cameras ?? [])
    .map((camera) => {
      const monitored = camera.onlineSeconds + camera.offlineSeconds;
      return {
        ...camera,
        monitored,
        availability: monitored > 0 ? (camera.onlineSeconds / monitored) * 100 : null,
      };
    })
    .sort((a, b) => (a.availability ?? 101) - (b.availability ?? 101));
  const online = rows.reduce((sum, r) => sum + r.onlineSeconds, 0);
  const monitored = rows.reduce((sum, r) => sum + r.monitored, 0);
  const elapsed = (report?.elapsedSeconds ?? 0) * rows.length;
  const coverage = elapsed > 0 ? Math.min(100, (monitored / elapsed) * 100) : null;
  const outages = rows.reduce((sum, r) => sum + r.outages, 0);
  const [year, number] = (report?.month ?? month).split("-").map(Number);

  return (
    <section className="page report">
      <header className="page-head">
        <div>
          <h2>Laporan ketersediaan CCTV</h2>
          <p>{monthName.format(new Date(year, number - 1, 1))}</p>
        </div>
        <div className="controls no-print">
          <input
            id="report-month"
            type="month"
            aria-label="Bulan laporan"
            value={month}
            max={thisMonth()}
            onChange={(event) => {
              if (/^\d{4}-\d\d$/.test(event.target.value)) setMonth(event.target.value);
            }}
          />
          <button type="button" disabled={!report} onClick={() => report && exportReportCsv(report)}>
            Unduh CSV
          </button>
          <button type="button" className="primary" disabled={!report} onClick={() => window.print()}>
            Cetak atau simpan PDF
          </button>
        </div>
      </header>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
      {report && monitored === 0 && (
        <p className="empty">
          Belum ada data untuk bulan ini. Pencatatan dimulai sejak versi ini dipasang di server.
        </p>
      )}
      {report && monitored > 0 && (
        <>
          <dl className="figures">
            <div>
              <dt>Ketersediaan rata-rata</dt>
              <dd>{percent((online / monitored) * 100)}</dd>
            </div>
            <div>
              <dt>Jumlah gangguan</dt>
              <dd>{outages.toLocaleString("id-ID")}</dd>
            </div>
            <div>
              <dt>Waktu terpantau</dt>
              <dd>{percent(coverage)}</dd>
            </div>
          </dl>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kamera</th>
                  <th>Lokasi</th>
                  <th className="num">Ketersediaan</th>
                  <th>Per hari, tanggal 1–{rows[0].daily.length}</th>
                  <th className="num">Gangguan</th>
                  <th className="num">Total offline</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">{row.name}</th>
                    <td>{row.group ?? "–"}</td>
                    <td className="num">
                      <b>{percent(row.availability)}</b>
                    </td>
                    <td>
                      <div className="days">
                        {row.daily.map((value, i) => (
                          <i
                            key={i}
                            data-level={level(value)}
                            title={`Tanggal ${i + 1}: ${value === null ? "tidak terpantau" : percent(value)}`}
                          />
                        ))}
                      </div>
                    </td>
                    <td className="num">{row.outages}</td>
                    <td className="num">
                      {row.offlineSeconds > 0 ? formatDuration(row.offlineSeconds) : "–"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="legend">
            <i data-level="good" /> 99% ke atas <i data-level="fair" /> 90–99%{" "}
            <i data-level="poor" /> di bawah 90% <i data-level="none" /> tidak terpantau
          </p>
          <p className="note">
            Ketersediaan dihitung dari waktu terpantau saja. Saat server dashboard mati, kamera
            tidak terpantau dan waktunya tidak dihitung online maupun offline. Online berarti kamera
            menjawab di jaringan, belum tentu gambarnya normal.
          </p>
          <div className="signatures only-print">
            <div>Dibuat oleh</div>
            <div>Mengetahui</div>
          </div>
          <p className="only-print">Dicetak {formatFull(new Date())}</p>
        </>
      )}
    </section>
  );
}
