import { useContext, useMemo, useState } from "react";
import { BotonNora } from "./noraGlobal.jsx";
import { supabase } from "../supabase.js";
import { Aviso } from "./acceso.jsx";
import { DATOS_FACT_VACIOS, DemoCtx, EXENCION_IVA, EquipoCtx } from "./constantes.js";
import { C, st } from "./estilos.js";
import { Field, MFooter, Modal, StatCard } from "./ui.jsx";
import { eur2, fechaES, toYMD, today, traducirError } from "./utilidades.js";

// Praxi NO emite facturas (así queda fuera de VERI*FACTU): genera justificantes de pago
// para el paciente y un resumen de cobros para que la gestoría haga las facturas.
export const MARCA_RESUMEN = "praxi_factura_generada";
const AVISO_NO_FACTURA = "Este documento no es una factura.";

async function nuevoPDF(titulo, autor) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.setProperties({ title: titulo, author: autor || "", creator: autor || "" });
  const tinta = [34, 22, 16], gris = [110, 96, 86];
  const txt = (t, x, y, o = {}) => { doc.setFont("helvetica", o.b ? "bold" : "normal"); doc.setFontSize(o.s || 10); doc.setTextColor(...(o.c || tinta)); doc.text(String(t ?? ""), x, y, o.align ? { align: o.align } : undefined); };
  return { doc, txt, gris, tinta };
}

function cabeceraEmisor(txt, gris, emisor, y) {
  const M = 20;
  txt(emisor.nombre || "", M, y, { b: true, s: 13 });
  const l = [emisor.nif && `NIF: ${emisor.nif}`, emisor.direccion, [emisor.cp, emisor.ciudad].filter(Boolean).join(" "),
    emisor.colegiado && `Nº de colegiado/a: ${emisor.colegiado}`, [emisor.telefono, emisor.email].filter(Boolean).join(" · ")].filter(Boolean);
  l.forEach((t, k) => txt(t, M, y + 6 + k * 5, { c: gris, s: 9.5 }));
  return y + 6 + l.length * 5;
}

// Justificante de pago (recibí) para el paciente
export async function descargarJustificantePDF(d) {
  const { doc, txt, gris } = await nuevoPDF("Justificante de pago", d.emisor.nombre);
  const M = 20, W = 210; let y = 24;
  const yEm = cabeceraEmisor(txt, gris, d.emisor, y);
  txt("JUSTIFICANTE DE PAGO", W - M, y, { b: true, s: 16, align: "right" });
  txt(`Fecha: ${fechaES(d.fecha)}`, W - M, y + 8, { s: 10, c: gris, align: "right" });
  y = Math.max(yEm, y + 12) + 10;
  doc.setDrawColor(205, 195, 180); doc.setLineWidth(0.3); doc.line(M, y, W - M, y); y += 12;
  const frase = `${d.emisor.nombre || "El/la profesional"} declara haber recibido de ${d.cliente || "el/la paciente"} la cantidad de ${eur2(d.importe)} en concepto de ${d.concepto}.`;
  doc.setFont("helvetica", "normal"); doc.setFontSize(11); doc.setTextColor(34, 22, 16);
  const l = doc.splitTextToSize(frase, W - 2 * M); doc.text(l, M, y); y += l.length * 6 + 8;
  if (d.formaPago) { txt(`Forma de pago: ${d.formaPago}`, M, y, { c: gris }); y += 8; }
  y += 6; txt(`${AVISO_NO_FACTURA} Si necesitas factura, pídesela a tu profesional.`, M, y, { s: 9, c: gris });
  doc.save(`Justificante de pago ${d.fecha}.pdf`);
}

// Filas del resumen de cobros de un mes (lo que necesita la gestoría para facturar)
export function filasResumen(patients, mes) {
  return patients.flatMap(p => (p.sesiones || []).filter(s => (s.fecha || "").startsWith(mes)).map(s => ({
    fecha: s.fecha, paciente: `${p.nombre || ""} ${p.apellidos || ""}`.trim(), nif: p.dni || "",
    direccion: p.direccion || "", cp: p.codigoPostal || "", ciudad: p.ciudad || "",
    concepto: `Sesión (${fechaES(s.fecha)})`, importe: Number(s.pago) || 0, cobrado: !!s.pagado,
  }))).sort((a, b) => a.fecha.localeCompare(b.fecha));
}

export function csvResumen(filas, exencion) {
  const esc = v => { const t = String(v ?? ""); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const cab = ["Fecha de la sesión", "Paciente", "NIF del paciente", "Dirección", "Código postal", "Ciudad", "Concepto", "Importe (€)", "IVA", "Cobrado"];
  const lineas = filas.map(f => [f.fecha, f.paciente, f.nif, f.direccion, f.cp, f.ciudad, f.concepto, f.importe.toFixed(2).replace(".", ","), exencion, f.cobrado ? "Sí" : "No"].map(esc).join(";"));
  return "﻿" + [cab.join(";"), ...lineas].join("\r\n");
}

export async function descargarResumenPDF({ emisor, mes, filas }) {
  try { localStorage.setItem(MARCA_RESUMEN, "1"); } catch { /* sin almacenamiento */ }
  const { doc, txt, gris } = await nuevoPDF(`Resumen de cobros ${mes}`, emisor.nombre);
  const M = 20, W = 210; let y = 24;
  const [a, m] = mes.split("-"); const nombreMes = new Date(Number(a), Number(m) - 1, 1).toLocaleDateString("es-ES", { month: "long", year: "numeric" });
  const yEm = cabeceraEmisor(txt, gris, emisor, y);
  txt("RESUMEN DE COBROS", W - M, y, { b: true, s: 16, align: "right" });
  txt(nombreMes, W - M, y + 8, { s: 10.5, align: "right" });
  txt("Borrador · no válido como factura", W - M, y + 14, { s: 9, c: [166, 107, 63], align: "right" });
  y = Math.max(yEm, y + 18) + 8;
  const cols = [M, M + 24, M + 84, M + 118, W - M - 22];
  const cabecera = () => { doc.setFillColor(240, 234, 224); doc.rect(M, y, W - 2 * M, 7, "F");
    ["FECHA", "PACIENTE", "NIF", "IMPORTE"].forEach((h, k) => txt(h, cols[k] + 2, y + 4.8, { b: true, s: 8, c: gris }));
    txt("COBRADO", W - M - 2, y + 4.8, { b: true, s: 8, c: gris, align: "right" }); y += 12; };
  cabecera();
  filas.forEach(f => {
    if (y > 275) { doc.addPage(); y = 20; cabecera(); }
    txt(fechaES(f.fecha), cols[0] + 2, y, { s: 9 });
    txt(doc.splitTextToSize(f.paciente, 58)[0], cols[1] + 2, y, { s: 9 });
    txt(f.nif || "—", cols[2] + 2, y, { s: 9, c: gris });
    txt(eur2(f.importe), cols[3] + 2, y, { s: 9 });
    txt(f.cobrado ? "Sí" : "Pendiente", W - M - 2, y, { s: 9, c: f.cobrado ? [74, 100, 56] : gris, align: "right" });
    y += 6.5;
  });
  const total = filas.reduce((s, f) => s + f.importe, 0), cobrado = filas.filter(f => f.cobrado).reduce((s, f) => s + f.importe, 0);
  y += 4; doc.setDrawColor(205, 195, 180); doc.line(M, y, W - M, y); y += 7;
  txt(`${filas.length} sesiones · Total ${eur2(total)} · Cobrado ${eur2(cobrado)} · Pendiente ${eur2(total - cobrado)}`, M, y, { b: true, s: 10 });
  y += 10;
  const notas = doc.splitTextToSize(`${AVISO_NO_FACTURA} Resumen para que tu gestoría o tú expidáis las facturas con un programa que cumpla la normativa (VERI*FACTU). Sesiones de asistencia sanitaria: operación exenta de IVA según el artículo 20.Uno.3º de la Ley 37/1992, salvo que tu asesor indique otra cosa.`, W - 2 * M);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...gris); doc.text(notas, M, y);
  doc.save(`Resumen de cobros ${mes}.pdf`);
}

// Datos de facturación del propio profesional
export function MisDatosFacturacionModal({yo,demo,onClose,onGuardado,onDemo}){
  const[form,setForm]=useState({...DATOS_FACT_VACIOS,...(yo.datos_facturacion||{})});
  const[err,setErr]=useState("");const[guardando,setGuardando]=useState(false);
  const f=k=>e=>{setForm(p=>({...p,[k]:e.target.value}));setErr("");};
  const guardar=async()=>{
    if(demo){onDemo();return;}
    if(!form.nombre.trim()||!form.nif.trim()){setErr("El nombre fiscal y el NIF son obligatorios.");return;}
    setGuardando(true);
    const limpio=Object.fromEntries(Object.entries(form).map(([k,v])=>[k,String(v||"").trim()]));
    const{error}=await supabase.rpc("guardar_mis_datos_facturacion",{p_datos:limpio});
    setGuardando(false);
    if(error){setErr(traducirError(error));return;}
    onGuardado(limpio);
  };
  return(
    <Modal onClose={onClose} title="Mis datos fiscales" width={560}>
      <div style={{fontSize:13,color:C.muted,lineHeight:1.6,marginBottom:14}}>Aparecen en tus justificantes de pago y en el resumen de cobros para tu gestoría. Praxi no aparece en ellos.</div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
        <div style={{gridColumn:"1/-1"}}><Field label="Nombre y apellidos o razón social *"><input style={st.input} value={form.nombre} onChange={f("nombre")}/></Field></div>
        <Field label="NIF *"><input style={st.input} value={form.nif} onChange={f("nif")}/></Field>
        <Field label="Nº de colegiado/a"><input style={st.input} value={form.colegiado} onChange={f("colegiado")}/></Field>
        <div style={{gridColumn:"1/-1"}}><Field label="Dirección"><input style={st.input} value={form.direccion} onChange={f("direccion")}/></Field></div>
        <Field label="Código postal"><input style={st.input} value={form.cp} onChange={f("cp")}/></Field>
        <Field label="Ciudad"><input style={st.input} value={form.ciudad} onChange={f("ciudad")}/></Field>
        <Field label="Teléfono"><input style={st.input} value={form.telefono} onChange={f("telefono")}/></Field>
        <Field label="Email"><input style={st.input} value={form.email} onChange={f("email")}/></Field>
      </div>
      <Aviso>{err}</Aviso>
      <MFooter onCancel={onClose} onSave={guardar} saving={guardando}/>
    </Modal>
  );
}

// Justificante de pago de una sesión (no es una factura)
export function GenerarFacturaModal({patient,sesion,onClose}){
  const demo=useContext(DemoCtx);
  const{miembros,miId,guardarMisDatosFact}=useContext(EquipoCtx);
  const prof=miembros.find(m=>m.id===(patient.profesionalId||miId))||miembros.find(m=>m.id===miId)||{};
  const yo=miembros.find(m=>m.id===miId)||{};
  const esMio=prof.id===miId;
  const[emisor,setEmisor]=useState({...DATOS_FACT_VACIOS,...(prof.datos_facturacion||{})});
  const[editarDatos,setEditarDatos]=useState(false);
  const[form,setForm]=useState({fecha:sesion.fecha||toYMD(today()),cliente:`${patient.nombre||""} ${patient.apellidos||""}`.trim(),
    concepto:`la sesión del ${fechaES(sesion.fecha)}`,importe:String(sesion.pago??""),formaPago:""});
  const[err,setErr]=useState("");const[generando,setGenerando]=useState(false);
  const f=k=>e=>{setForm(p=>({...p,[k]:e.target.value}));setErr("");};
  const faltan=!emisor.nombre||!emisor.nif;
  const generar=async()=>{
    if(faltan){setErr("Faltan tus datos fiscales (nombre y NIF).");return;}
    if(!(Number(String(form.importe).replace(",","."))>0)){setErr("Indica el importe cobrado.");return;}
    setGenerando(true);
    try{await descargarJustificantePDF({emisor,fecha:form.fecha,cliente:form.cliente.trim(),concepto:form.concepto.trim(),importe:Number(String(form.importe).replace(",",".")),formaPago:form.formaPago.trim()});}
    catch{setErr("No se ha podido generar el PDF. Inténtalo de nuevo.");}
    setGenerando(false);
  };
  const g2={display:"grid",gridTemplateColumns:"1fr 1fr",gap:12};
  return(
    <Modal onClose={onClose} title="Justificante de pago" width={560}>
      {faltan
        ?<div style={{padding:"10px 14px",background:C.amD,borderRadius:10,fontSize:13,color:C.text,lineHeight:1.5,marginBottom:14}}>
            {esMio?<>Aún no has guardado tus datos fiscales. <button style={{...st.btn("sm"),marginLeft:6}} onClick={()=>setEditarDatos(true)}>Añadir mis datos</button></>
              :<>{prof.nombre||"El profesional"} aún no ha guardado sus datos fiscales. Debe hacerlo desde «Resumen de cobros».</>}
          </div>
        :<div style={{padding:"10px 14px",background:C.bone,border:`1px solid ${C.border}`,borderRadius:10,fontSize:13,lineHeight:1.55,marginBottom:14,display:"flex",justifyContent:"space-between",gap:10}}>
            <div><b>{emisor.nombre}</b> · NIF {emisor.nif}</div>
            {esMio&&<button style={{...st.btn("sm"),alignSelf:"flex-start"}} onClick={()=>setEditarDatos(true)}>Editar</button>}
          </div>}
      <div style={g2}>
        <Field label="Recibido de"><input style={st.input} value={form.cliente} onChange={f("cliente")}/></Field>
        <Field label="Fecha"><input type="date" style={st.input} value={form.fecha} onChange={f("fecha")}/></Field>
        <Field label="Importe (€)"><input style={st.input} inputMode="decimal" value={form.importe} onChange={f("importe")}/></Field>
        <Field label="Forma de pago (opcional)"><input style={st.input} value={form.formaPago} onChange={f("formaPago")} placeholder="Bizum, transferencia…"/></Field>
        <div style={{gridColumn:"1/-1"}}><Field label="En concepto de"><input style={st.input} value={form.concepto} onChange={f("concepto")}/></Field></div>
      </div>
      <div style={{fontSize:11.5,color:C.muted,marginTop:12,lineHeight:1.5}}>El justificante acredita que el paciente ha pagado; no es una factura. Las facturas las haces con tu gestoría a partir del resumen de cobros.</div>
      <Aviso>{err}</Aviso>
      <div style={{display:"flex",gap:10,marginTop:16,justifyContent:"flex-end"}}>
        <button style={st.btn("ghost")} onClick={onClose}>Cerrar</button>
        <button style={{...st.btn(),background:C.accent,color:C.bone,opacity:generando?0.6:1}} disabled={generando} onClick={generar}>{generando?"Generando…":"Descargar justificante"}</button>
      </div>
      {editarDatos&&<MisDatosFacturacionModal yo={yo} demo={demo} onClose={()=>setEditarDatos(false)}
        onDemo={()=>{setEditarDatos(false);setErr("En la demo no se guardan datos.");}}
        onGuardado={d=>{guardarMisDatosFact(d);setEmisor({...DATOS_FACT_VACIOS,...d});setEditarDatos(false);}}/>}
    </Modal>
  );
}

// Exportar el resumen de un mes para la gestoría
function ExportarGestoriaModal({patients,onClose}){
  const{miembros,miId}=useContext(EquipoCtx);
  const emisor={...DATOS_FACT_VACIOS,...((miembros.find(m=>m.id===miId)||{}).datos_facturacion||{})};
  const hoy=toYMD(today());
  const mesAnterior=(()=>{const[a,m]=hoy.split("-").map(Number);return m===1?`${a-1}-12`:`${a}-${String(m-1).padStart(2,"0")}`;})();
  const[mes,setMes]=useState(mesAnterior);
  const filas=filasResumen(patients,mes);
  const total=filas.reduce((s,f)=>s+f.importe,0);
  const descargarCSV=()=>{
    const blob=new Blob([csvResumen(filas,"Exenta (art. 20.Uno.3º LIVA)")],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`Resumen de cobros ${mes}.csv`;a.click();URL.revokeObjectURL(a.href);
    try{localStorage.setItem(MARCA_RESUMEN,"1");}catch{/* sin almacenamiento */}
  };
  return(
    <Modal onClose={onClose} title="Resumen para tu gestoría" width={480}>
      <div style={{fontSize:13,color:C.text,lineHeight:1.6,marginBottom:14}}>Descarga las sesiones del mes con los datos que necesita tu gestoría para hacer tus facturas: paciente, NIF, fecha, importe y si está cobrado.</div>
      <Field label="Mes"><input type="month" style={st.input} value={mes} onChange={e=>setMes(e.target.value)}/></Field>
      <div style={{fontSize:13,color:C.muted,margin:"12px 0"}}>{filas.length} sesiones · {eur2(total)}</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button style={st.btn()} disabled={!filas.length} onClick={descargarCSV}>Excel (CSV)</button>
        <button style={st.btn("sm")} disabled={!filas.length} onClick={()=>descargarResumenPDF({emisor,mes,filas})}>PDF</button>
      </div>
      <div style={{fontSize:11.5,color:C.muted,marginTop:14,lineHeight:1.5}}>Praxi no emite facturas. Las facturas tienen que hacerse con un programa que cumpla la normativa (VERI*FACTU), normalmente el de tu gestoría.</div>
    </Modal>
  );
}

// Nueva factura: de una sesión ya registrada o de un cobro nuevo (crea la sesión)
export function NuevaFacturaModal({patients,onClose,onContinuar}){
  const ordenados=[...patients].sort((a,b)=>`${a.nombre} ${a.apellidos}`.localeCompare(`${b.nombre} ${b.apellidos}`,"es"));
  const[pid,setPid]=useState("");
  const pa=patients.find(p=>String(p.id)===String(pid));
  const sesiones=pa?[...pa.sesiones].sort((a,b)=>(b.fecha||"").localeCompare(a.fecha||"")):[];
  const[modo,setModo]=useState("nueva");
  const[sesId,setSesId]=useState("");
  const[fecha,setFecha]=useState(toYMD(today()));
  const[importe,setImporte]=useState("");
  const[pagado,setPagado]=useState(false);
  const[err,setErr]=useState("");
  const continuar=()=>{
    if(!pa){setErr("Elige un paciente.");return;}
    if(modo==="existente"){const s=sesiones.find(x=>String(x.id)===String(sesId));if(!s){setErr("Elige la sesión.");return;}onContinuar(pa,s,false);return;}
    if(!fecha||!(Number(importe)>0)){setErr("Indica la fecha y un importe mayor que 0.");return;}
    const n=pa.sesiones.length+1;
    onContinuar(pa,{id:Date.now(),numero:n,fecha,pago:Number(importe),pagado,trabajado:"",observaciones:"",estadoEmocional:5,alianza:5,observacionesAdicionales:"",factura:`FAC-${String(pa.id).slice(-2)}${String(n).padStart(3,"0")}`},true);
  };
  return(
    <Modal onClose={onClose} title="Nuevo cobro" width={480}>
      <div style={{display:"flex",flexDirection:"column",gap:14}}>
        <Field label="Paciente">
          <select style={st.input} value={pid} onChange={e=>{setPid(e.target.value);setSesId("");setErr("");}}>
            <option value="">Elige un paciente…</option>
            {ordenados.map(p=><option key={p.id} value={p.id}>{p.nombre} {p.apellidos}</option>)}
          </select>
          {patients.length===0&&<div style={{fontSize:12,color:C.muted,marginTop:6}}>Primero da de alta al paciente en «Pacientes».</div>}
        </Field>
        {pa&&<div style={{display:"flex",gap:4,background:C.bone,borderRadius:10,border:`1px solid ${C.border}`,padding:3,width:"fit-content"}}>
          {[["nueva","Cobro nuevo"],["existente","Sesión ya registrada"]].map(([v,l])=>(
            <button key={v} type="button" style={{...st.btn("sm"),background:modo===v?C.accent:"transparent",color:modo===v?C.bone:C.muted,border:"none"}} onClick={()=>{setModo(v);setErr("");}}>{l}</button>
          ))}
        </div>}
        {pa&&modo==="nueva"&&<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
          <Field label="Fecha de la sesión"><input type="date" style={st.input} value={fecha} onChange={e=>setFecha(e.target.value)}/></Field>
          <Field label="Importe €"><input type="number" min="0" step="0.01" style={st.input} value={importe} onChange={e=>setImporte(e.target.value)} placeholder="60"/></Field>
          <Field label="Estado"><select style={st.input} value={String(pagado)} onChange={e=>setPagado(e.target.value==="true")}><option value="false">Pendiente</option><option value="true">Cobrada</option></select></Field>
        </div>}
        {pa&&modo==="existente"&&<Field label="Sesión">
          {sesiones.length?<select style={st.input} value={sesId} onChange={e=>setSesId(e.target.value)}>
            <option value="">Elige la sesión…</option>
            {sesiones.map(s=><option key={s.id} value={s.id}>Sesión {s.numero} · {fechaES(s.fecha)} · {eur2(s.pago)}</option>)}
          </select>:<div style={{fontSize:12.5,color:C.muted}}>Este paciente no tiene sesiones registradas. Usa «Cobro nuevo».</div>}
        </Field>}
        {pa&&modo==="nueva"&&<div style={{fontSize:12,color:C.muted,lineHeight:1.5}}>Se registrará como sesión en su ficha para que el cobro quede enlazado.</div>}
        {err&&<div role="alert" style={{fontSize:12.5,color:C.red}}>{err}</div>}
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:20}}>
        <button style={st.btn("ghost")} onClick={onClose}>Cancelar</button>
        <button style={st.btn()} onClick={continuar}>Continuar</button>
      </div>
    </Modal>
  );
}

export function Facturas({patients,setPatients}){
  const[filtro,setFiltro]=useState("todas");
  const[busqueda,setBusqueda]=useState("");
  const[viewF,setViewF]=useState(null);
  const[editF,setEditF]=useState(null);
  const[editPago,setEditPago]=useState("");
  const[nueva,setNueva]=useState(false);

  const updateImporte=(sesId,pacId,nuevoPago)=>{
    setPatients(ps=>ps.map(p=>p.id===pacId?{...p,sesiones:p.sesiones.map(s=>s.id===sesId?{...s,pago:Number(nuevoPago)}:s)}:p));
    setEditF(null);
  };

  const todasFacturas=useMemo(()=>
    patients.flatMap(p=>p.sesiones.map(s=>({
      ...s,
      pacienteNombre:`${p.nombre} ${p.apellidos}`,
      pacienteId:p.id,
      email:p.email,
      telefono:p.telefono,
    }))).sort((a,b)=>b.fecha.localeCompare(a.fecha))
  ,[patients]);

  const filtradas=todasFacturas
    .filter(f=>filtro==="todas"||( filtro==="pagadas"&&f.pagado)||(filtro==="pendientes"&&!f.pagado))
    .filter(f=>!busqueda||f.pacienteNombre.toLowerCase().includes(busqueda.toLowerCase()));

  const totalCobrado=todasFacturas.filter(f=>f.pagado).reduce((a,f)=>a+f.pago,0);
  const totalPendiente=todasFacturas.filter(f=>!f.pagado).reduce((a,f)=>a+f.pago,0);

  const[genF,setGenF]=useState(null);
  const[misDatos,setMisDatos]=useState(false);
  const[exportar,setExportar]=useState(false);
  const demo=useContext(DemoCtx);
  const{miembros,miId,guardarMisDatosFact}=useContext(EquipoCtx);
  const yo=miembros.find(m=>m.id===miId)||{};
  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:12,marginBottom:20}}>
        <div>
          <div style={{fontSize:36,fontWeight:400,fontFamily:"'Instrument Serif',serif",letterSpacing:"-0.02em"}}>Resumen de cobros</div>
          <div style={{fontSize:13,color:C.muted,marginTop:2}}>{todasFacturas.length} sesiones · Praxi no emite facturas: este resumen es para tu gestoría</div>
        </div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <BotonNora/>
          <button style={{...st.btn("sm"),background:C.bone,color:C.walnut}} onClick={()=>setMisDatos(true)}>{yo.datos_facturacion?.nif?"Mis datos fiscales":"⚠ Añadir mis datos fiscales"}</button>
          <button style={{...st.btn("sm"),background:C.bone,color:C.walnut}} onClick={()=>setExportar(true)}>Resumen para tu gestoría</button>
          <button style={st.btn("sm")} onClick={()=>setNueva(true)}>+ Nuevo cobro</button>
        </div>
      </div>

      {/* Stats */}
      <div className="praxi-cols-fijas" style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:14,marginBottom:22}}>
        <StatCard val={todasFacturas.length} label="Sesiones" color={C.aL}/>
        <StatCard val={`${totalCobrado}€`} label="Cobrado" color={C.green}/>
        <StatCard val={`${totalPendiente}€`} label="Pendiente" color={C.amber}/>
      </div>

      {/* Filtros y búsqueda */}
      <div style={{display:"flex",gap:10,marginBottom:16,alignItems:"center"}}>
        <input style={{...st.input,maxWidth:220}} placeholder="Buscar paciente..." value={busqueda} onChange={e=>setBusqueda(e.target.value)}/>
        <div style={{display:"flex",gap:4,background:C.bone,borderRadius:10,border:`1px solid ${C.border}`,padding:3}}>
          {[["todas","Todas"],["pagadas","Cobradas"],["pendientes","Pendientes"]].map(([v,l])=>(
            <button key={v} style={{...st.btn("sm"),background:filtro===v?C.accent:"transparent",color:filtro===v?C.bone:C.muted,border:"none"}} onClick={()=>setFiltro(v)}>{l}</button>
          ))}
        </div>
        <div style={{fontSize:13,color:C.muted,marginLeft:"auto"}}>{filtradas.length} resultados</div>
      </div>

      {/* Tabla */}
      <div style={st.card}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead>
            <tr>
              <th style={st.th}>Paciente</th>
              <th style={st.th}>Fecha</th>
              <th style={st.th}>Sesión</th>
              <th style={st.th}>Importe</th>
              <th style={st.th}>Estado</th>
              <th style={st.th}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {filtradas.length===0&&<tr><td colSpan={6} style={{...st.td,textAlign:"center",color:C.muted,padding:32}}>Sin cobros</td></tr>}
            {filtradas.map(f=>(
              <tr key={f.id}>
                <td style={st.td}><div style={{fontWeight:600,fontSize:13}}>{f.pacienteNombre}</div></td>
                <td style={st.td}>{f.fecha}</td>
                <td style={st.td}>Sesión {f.numero}</td>
                <td style={st.td}>
                  {editF===f.id
                    ?<div style={{display:"flex",gap:5,alignItems:"center"}}>
                        <input type="number" style={{...st.input,width:70,padding:"4px 8px"}} value={editPago} onChange={e=>setEditPago(e.target.value)} autoFocus onKeyDown={e=>{if(e.key==="Enter")updateImporte(f.id,f.pacienteId,editPago);if(e.key==="Escape")setEditF(null);}}/>
                        <button style={{...st.btn("sm"),background:C.gD,color:C.green}} onClick={()=>updateImporte(f.id,f.pacienteId,editPago)}>✓</button>
                        <button style={st.btn("ghost")} onClick={()=>setEditF(null)}>✕</button>
                      </div>
                    :<div style={{display:"flex",gap:6,alignItems:"center"}}>
                        <strong>{f.pago}€</strong>
                        <button style={{...st.btn("sm"),fontSize:10,padding:"2px 7px",color:C.muted,background:"transparent"}} onClick={()=>{setEditF(f.id);setEditPago(f.pago);}}>✏</button>
                      </div>
                  }
                </td>
                <td style={st.td}><span style={st.badge(f.pagado?C.green:C.amber,f.pagado?C.gD:C.amD)}>{f.pagado?"Cobrado":"Pendiente"}</span></td>
                <td style={st.td}>
                  <div style={st.rowActions}>
                    {f.pagado?<button style={st.btn("sm")} onClick={()=>setGenF(f)}>Justificante</button>:<span style={{fontSize:12,color:C.muted}}>—</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Modal vista previa factura */}
      {genF&&(()=>{const pa=patients.find(x=>x.id===genF.pacienteId);return pa&&<GenerarFacturaModal patient={pa} sesion={genF} onClose={()=>setGenF(null)}/>;})()}
      {exportar&&<ExportarGestoriaModal patients={patients} onClose={()=>setExportar(false)}/>}
      {misDatos&&<MisDatosFacturacionModal yo={yo} demo={demo} onClose={()=>setMisDatos(false)} onDemo={()=>setMisDatos(false)}
        onGuardado={d=>{guardarMisDatosFact(d);setMisDatos(false);}}/>}
      {nueva&&<NuevaFacturaModal patients={patients} onClose={()=>setNueva(false)} onContinuar={(pa,ses,esNueva)=>{if(esNueva)setPatients(ps=>ps.map(x=>x.id===pa.id?{...x,sesiones:[...x.sesiones,ses]}:x));setNueva(false);if(ses.pagado)setGenF({...ses,pacienteId:pa.id,pacienteNombre:`${pa.nombre} ${pa.apellidos}`});}}/>}
    </div>
  );
}
