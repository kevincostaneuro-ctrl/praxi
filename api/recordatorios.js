// ═════════════════════════════════════════════════════════════════════════════
// Praxi — recordatorios de cita por email (24 h antes)
// Vercel lo ejecuta una vez al día (vercel.json → crons) y envía, por Brevo, un aviso
// de las citas de mañana de las clínicas que tienen los recordatorios activados.
// El email solo lleva: nombre de pila, día, hora, profesional y enlace de videollamada.
// Nada clínico (ni tipo de cita, ni motivo, ni notas).
// Claves (solo en Vercel): CRON_SECRET, BREVO_API_KEY, BREVO_REMITENTE (email
// verificado en Brevo), SUPABASE_SERVICE_ROLE_KEY.
// ═════════════════════════════════════════════════════════════════════════════
import { responder, supabaseServicio } from "./_pagos.js";

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Mañana en Madrid, como AAAA-MM-DD
export function mananaMadrid(ahora = new Date()) {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);
  const d = new Date(`${hoy}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function fechaLarga(ymd) {
  const d = new Date(`${ymd}T12:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
}

export function emailRecordatorio(c) {
  const hola = c.nombre ? `Hola, ${c.nombre}:` : "Hola:";
  const con = c.profesional ? ` con ${c.profesional}` : "";
  const cuando = `mañana, ${fechaLarga(c.fecha)}, a las ${c.hora}`;
  const texto = [
    hola, "",
    `Te recordamos tu cita${con} ${cuando}.`,
    ...(c.enlace ? ["", `Enlace de la videollamada: ${c.enlace}`] : []),
    "", "Si no puedes asistir, avisa a tu profesional respondiendo a este email.",
    "", "Mensaje automático enviado por Praxi en nombre de tu profesional.",
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#2B211B;line-height:1.6">
<p>${esc(hola)}</p>
<p>Te recordamos tu cita${esc(con)} <b>${esc(cuando)}</b>.</p>
${c.enlace ? `<p>Enlace de la videollamada: <a href="${esc(c.enlace)}">${esc(c.enlace)}</a></p>` : ""}
<p>Si no puedes asistir, avisa a tu profesional respondiendo a este email.</p>
<p style="font-size:12px;color:#8A7A6E">Mensaje automático enviado por Praxi en nombre de tu profesional.</p></div>`;
  return { asunto: `Recordatorio de tu cita de mañana a las ${c.hora}`, texto, html };
}

async function enviar(c, fetchImpl) {
  const e = emailRecordatorio(c);
  const r = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": process.env.BREVO_API_KEY, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: c.profesional ? `${c.profesional} (vía Praxi)` : "Praxi", email: process.env.BREVO_REMITENTE },
      to: [{ email: c.email }],
      ...(c.email_profesional ? { replyTo: { email: c.email_profesional, name: c.profesional || undefined } } : {}),
      subject: e.asunto, textContent: e.texto, htmlContent: e.html,
    }),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}`);
}

export default async function handler(req, res, fetchImpl = fetch, ahora = new Date()) {
  if ((req.headers.authorization || "") !== `Bearer ${process.env.CRON_SECRET}` || !process.env.CRON_SECRET) return responder(res, 401, { error: "No autorizado" });
  if (!process.env.BREVO_API_KEY || !process.env.BREVO_REMITENTE || !process.env.SUPABASE_SERVICE_ROLE_KEY) return responder(res, 503, { error: "Recordatorios sin configurar" });
  const dia = mananaMadrid(ahora);
  const citas = await supabaseServicio("rpc/citas_para_recordar", { metodo: "POST", cuerpo: { p_dia: dia }, fetchImpl });
  let enviados = 0, fallos = 0;
  for (const c of citas || []) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email || "")) continue;
    try {
      await enviar(c, fetchImpl);
      await supabaseServicio("recordatorios_enviados", { metodo: "POST", cuerpo: { clinica_id: c.clinica_id, cita_id: c.cita_id, fecha_cita: c.fecha }, prefer: "return=minimal", fetchImpl });
      enviados++;
    } catch (e) { fallos++; console.error("Recordatorio", c.clinica_id, c.cita_id, e?.message); }
  }
  return responder(res, 200, { dia, enviados, fallos });
}
