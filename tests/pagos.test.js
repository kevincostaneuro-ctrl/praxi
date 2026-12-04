import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { estadoPlan, superaLimitePacientes } from "../src/app/plan.js";
import { estadoDesdeStripe, filaSuscripcion, firmaValida, formulario } from "../api/_pagos.js";

const DIA = 86400000;
const ahora = new Date("2027-01-15T12:00:00Z");

describe("estadoPlan", () => {
  it("prueba de 90 días desde que se crea la clínica", () => {
    const e = estadoPlan({ clinica: { creado_en: new Date(ahora - 80 * DIA).toISOString() }, ahora });
    expect(e.plan).toBe("prueba"); expect(e.diasPrueba).toBe(10); expect(e.soloLectura).toBe(false);
  });
  it("sin suscripción tras la prueba: solo lectura", () => {
    const e = estadoPlan({ clinica: { creado_en: new Date(ahora - 91 * DIA).toISOString() }, ahora });
    expect(e.plan).toBe("caducado"); expect(e.soloLectura).toBe(true);
  });
  it("Básico: límite de 10 pacientes", () => {
    const e = estadoPlan({ clinica: {}, suscripcion: { plan: "basico", estado: "activa" }, ahora });
    expect(e.limitePacientes).toBe(10); expect(e.maxProfesionales).toBe(1);
  });
  it("impago: 14 días de gracia y luego solo lectura", () => {
    const clinica = { creado_en: "2025-01-01" };
    const dentro = estadoPlan({ clinica, suscripcion: { plan: "profesional", estado: "impagada", fin_periodo: new Date(ahora - 10 * DIA).toISOString() }, ahora });
    expect(dentro.plan).toBe("profesional"); expect(dentro.impago).toBe(true);
    const fuera = estadoPlan({ clinica, suscripcion: { plan: "profesional", estado: "impagada", fin_periodo: new Date(ahora - 20 * DIA).toISOString() }, ahora });
    expect(fuera.plan).toBe("caducado");
  });
  it("Clínica: hasta 10 profesionales con precio fijo", () => {
    expect(estadoPlan({ clinica: {}, suscripcion: { plan: "clinica", estado: "activa" }, ahora }).maxProfesionales).toBe(10);
  });
});

describe("superaLimitePacientes", () => {
  const pacientes = Array.from({ length: 11 }, (_, i) => ({ id: i + 1 }));
  const citas = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, pacienteId: i + 1, fecha: "2027-01-10" }));
  it("no deja activar al paciente 11", () => {
    const despues = [...citas, { id: 99, pacienteId: 11, fecha: "2027-01-20" }];
    expect(superaLimitePacientes({ limite: 10, citasAntes: citas, citasDespues: despues, pacientesAntes: pacientes, pacientesDespues: pacientes, ahora })).toBe(true);
  });
  it("sí deja más citas a pacientes ya activos", () => {
    const despues = [...citas, { id: 99, pacienteId: 3, fecha: "2027-01-20" }];
    expect(superaLimitePacientes({ limite: 10, citasAntes: citas, citasDespues: despues, pacientesAntes: pacientes, pacientesDespues: pacientes, ahora })).toBe(false);
  });
});

describe("Stripe", () => {
  it("codifica formularios anidados", () => {
    expect(formulario({ a: { 0: { b: 1 } }, c: "x y" })).toBe("a%5B0%5D%5Bb%5D=1&c=x%20y");
  });
  it("comprueba la firma del webhook", () => {
    const secreto = "whsec_prueba", cuerpo = '{"id":"evt_1"}', t = Math.floor(Date.now() / 1000);
    const firma = crypto.createHmac("sha256", secreto).update(`${t}.${cuerpo}`).digest("hex");
    expect(firmaValida(cuerpo, `t=${t},v1=${firma}`, secreto)).toBe(true);
    expect(firmaValida(cuerpo + " ", `t=${t},v1=${firma}`, secreto)).toBe(false);
    expect(firmaValida(cuerpo, `t=${t - 1000},v1=${firma}`, secreto)).toBe(false);
  });
  it("traduce la suscripción de Stripe a una fila", () => {
    const f = filaSuscripcion({ id: "sub_1", customer: "cus_1", status: "past_due", current_period_end: 1800000000, metadata: { clinica_id: "c1", plan: "clinica", periodo: "anual", extra: "2" } });
    expect(f).toMatchObject({ clinica_id: "c1", plan: "clinica", periodo: "anual", estado: "impagada", profesionales_extra: 2, stripe_customer_id: "cus_1" });
    expect(estadoDesdeStripe("canceled")).toBe("cancelada");
  });
});

// ── Condiciones unificadas ───────────────────────────────────────────────────
import { PLANES, planesPosibles, tieneInforme, tieneRecordatorios } from "../src/app/plan.js";
import { PRECIOS } from "../api/_pagos.js";
import pago from "../api/pago.js";
import recordatorios, { emailRecordatorio, mananaMadrid } from "../api/recordatorios.js";

function resFalso() { const r = { status(c) { r.code = c; return r; }, setHeader() { return r; }, send(b) { r.body = JSON.parse(b); return r; } }; return r; }

describe("precios y funciones por plan", () => {
  it("Clínica 49 €/mes y 490 €/año en la app y en el cobro", () => {
    expect([PLANES.clinica.mensual, PLANES.clinica.anual]).toEqual([49, 490]);
    expect([PRECIOS.clinica.mensual, PRECIOS.clinica.anual]).toEqual([4900, 49000]);
    expect(PRECIOS.clinica.anual).toBeLessThan(PRECIOS.clinica.mensual * 12);
    expect(PRECIOS.extra).toBeUndefined();
  });
  it("informe y recordatorios desde Profesional (y en la prueba)", () => {
    expect(tieneInforme("basico")).toBe(false);
    expect(["prueba", "profesional", "fundador", "clinica"].every(tieneInforme)).toBe(true);
    expect(tieneRecordatorios("basico")).toBe(false);
    expect(tieneRecordatorios("caducado")).toBe(false);
  });
  it("con más de un profesional solo se puede contratar Clínica", () => {
    expect(planesPosibles(1)).toContain("profesional");
    expect(planesPosibles(3)).toEqual(["clinica"]);
  });
});

describe("cobro: fundador y equipo", () => {
  const entorno = () => { process.env.STRIPE_SECRET_KEY = "sk_test_x"; process.env.SUPABASE_SERVICE_ROLE_KEY = "srv"; };
  const fetchFalso = ({ plaza = null, miembros = 1 } = {}) => async (url, op = {}) => {
    const json = d => ({ ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) });
    if (url.includes("/auth/v1/user")) return json({ id: "u1", email: "a@b.es" });
    if (url.includes("/rest/v1/miembros?select=id,activo,rol")) return json([{ id: "m1", activo: true, rol: "admin", clinica_id: "c1" }]);
    if (url.includes("/rest/v1/suscripciones")) return json([]);
    if (url.includes("/rest/v1/clinicas")) return json([{ fundador_plaza: plaza }]);
    if (url.includes("/rest/v1/miembros?clinica_id")) return json(Array.from({ length: miembros }, (_, i) => ({ id: i })));
    if (url.includes("tax_rates")) return json(op.method === "GET" ? { data: [{ id: "txr_1", percentage: 21, inclusive: true, display_name: "IVA" }] } : { id: "txr_1" });
    if (url.includes("checkout/sessions")) return json({ url: "https://checkout.stripe.test/s", cuerpo: op.body });
    throw new Error("URL no esperada " + url);
  };
  const pedir = cuerpo => ({ method: "POST", headers: { authorization: "Bearer t" }, body: cuerpo });
  it("sin plaza no se puede contratar Fundador", async () => {
    entorno(); const res = resFalso();
    await pago(pedir({ accion: "elegir", plan: "fundador" }), res, fetchFalso({ plaza: null }));
    expect(res.code).toBe(400);
  });
  it("con plaza sí, aunque sea después de abril (no se mira la fecha del pago)", async () => {
    entorno(); const res = resFalso();
    await pago(pedir({ accion: "elegir", plan: "fundador" }), res, fetchFalso({ plaza: 37 }));
    expect(res.code).toBe(200);
  });
  it("con 3 profesionales, Profesional se rechaza y Clínica se acepta", async () => {
    entorno(); let res = resFalso();
    await pago(pedir({ accion: "elegir", plan: "profesional" }), res, fetchFalso({ miembros: 3 }));
    expect(res.code).toBe(400);
    res = resFalso();
    await pago(pedir({ accion: "elegir", plan: "clinica", periodo: "anual" }), res, fetchFalso({ miembros: 10 }));
    expect(res.code).toBe(200);
    res = resFalso();
    await pago(pedir({ accion: "elegir", plan: "clinica" }), res, fetchFalso({ miembros: 11 }));
    expect(res.code).toBe(400);
  });
});

describe("recordatorios por email (de principio a fin, con datos ficticios)", () => {
  it("mañana se calcula en hora de Madrid", () => {
    expect(mananaMadrid(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-02");
    expect(mananaMadrid(new Date("2026-12-10T10:00:00Z"))).toBe("2026-12-11");
  });
  it("el email no lleva nada clínico", () => {
    const e = emailRecordatorio({ nombre: "Lucía", fecha: "2026-12-11", hora: "17:00", profesional: "Laura Martín", enlace: "https://meet.example/abc" });
    expect(e.asunto).toBe("Recordatorio de tu cita de mañana a las 17:00");
    expect(e.texto).toContain("viernes 11 de diciembre");
    expect(e.texto).toContain("https://meet.example/abc");
    expect(e.texto).not.toMatch(/sesión|terapia|psicolog|diagn|motivo/i);
  });
  it("envía por Brevo, apunta el envío y rechaza llamadas sin clave", async () => {
    Object.assign(process.env, { CRON_SECRET: "cron", BREVO_API_KEY: "brevo", BREVO_REMITENTE: "avisos@praxiclinic.com", SUPABASE_SERVICE_ROLE_KEY: "srv" });
    const llamadas = [];
    const f = async (url, op = {}) => {
      llamadas.push({ url, cuerpo: op.body ? JSON.parse(op.body) : null });
      const ok = d => ({ ok: true, status: 200, json: async () => d, text: async () => (d == null ? "" : JSON.stringify(d)) });
      if (url.endsWith("/rpc/citas_para_recordar")) return ok([
        { clinica_id: "c1", cita_id: 1, fecha: "2026-12-11", hora: "17:00", email: "lucia@ejemplo.es", nombre: "Lucía", profesional: "Laura Martín", email_profesional: "laura@ejemplo.es", enlace: null },
        { clinica_id: "c1", cita_id: 2, fecha: "2026-12-11", hora: "18:00", email: "no-es-un-email", nombre: "X", profesional: "Laura Martín" },
      ]);
      if (url.includes("api.brevo.com")) return ok({ messageId: "m1" });
      if (url.endsWith("/rest/v1/recordatorios_enviados")) return ok(null);
      throw new Error("URL no esperada " + url);
    };
    const sin = resFalso();
    await recordatorios({ headers: {} }, sin, f);
    expect(sin.code).toBe(401);
    const res = resFalso();
    await recordatorios({ headers: { authorization: "Bearer cron" } }, res, f, new Date("2026-12-10T17:00:00Z"));
    expect(res.body).toEqual({ dia: "2026-12-11", enviados: 1, fallos: 0 });
    const brevo = llamadas.find(l => l.url.includes("brevo"));
    expect(brevo.cuerpo.to).toEqual([{ email: "lucia@ejemplo.es" }]);
    expect(brevo.cuerpo.replyTo.email).toBe("laura@ejemplo.es");
    expect(llamadas.find(l => l.url.endsWith("recordatorios_enviados")).cuerpo).toEqual({ clinica_id: "c1", cita_id: 1, fecha_cita: "2026-12-11" });
  });
});

import { filasResumen, csvResumen } from "../src/app/facturas.jsx";
describe("resumen de cobros para la gestoría", () => {
  const pacientes = [
    { nombre: "Ana", apellidos: "Vega", dni: "12345678Z", sesiones: [{ fecha: "2027-01-10", pago: 60, pagado: true }, { fecha: "2027-02-01", pago: 60, pagado: false }] },
    { nombre: "Luis", apellidos: "Mora; Díaz", sesiones: [{ fecha: "2027-01-03", pago: 55.5, pagado: false }] },
  ];
  it("filtra por mes y ordena por fecha", () => {
    const f = filasResumen(pacientes, "2027-01");
    expect(f.map(x => x.paciente)).toEqual(["Luis Mora; Díaz", "Ana Vega"]);
  });
  it("genera CSV con BOM, separador ; y sin número de factura", () => {
    const csv = csvResumen(filasResumen(pacientes, "2027-01"), "Exenta");
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('"Luis Mora; Díaz"');
    expect(csv).toContain("55,50");
    expect(csv.toLowerCase()).not.toContain("factura");
  });
});
