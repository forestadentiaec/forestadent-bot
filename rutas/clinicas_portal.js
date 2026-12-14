const express = require('express');
const router = express.Router();
const {
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    HistoriaClinica,
    PlanPagoPaciente,
    generarTokenPortal,
    obtenerSiguienteNumeroPaciente
} = require('../modelos/BaseDatos');
const { obtenerAhoraEcuador, asegurarDoctorPrincipal } = require('../utilidades/agenda');
const { obtenerEstadoCuentaNormalizado } = require('../utilidades/creditos');
const { transmitirPdfPortalPaciente } = require('../utilidades/pdf_erp');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizarTelefonoEC(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) limpio = '593' + limpio.substring(1);
    return limpio;
}

function obtenerUrlBase(req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    return `${proto}://${req.get('host')}`;
}

function ultimos4Cedula(str) {
    const limpio = String(str || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return limpio.length >= 4 ? limpio.slice(-4) : '';
}

function dinero(v) {
    return `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ==========================================
// 1. MIDDLEWARES DE SESIÓN CLÍNICA
// ==========================================
async function verificarSesionFinanzas(req, res, next) {
    try {
        if (!req.session || !req.session.clinicaId) return res.redirect('/mi-clinica/login');
        const clinica = await Clinica.findById(req.session.clinicaId);
        const estado = obtenerEstadoCuentaNormalizado(clinica);
        const esSoporte = Boolean(req.session.modoSoporteClinica);

        if (!clinica || (estado === 'bloqueado' && !esSoporte)) {
            return res.redirect('/mi-clinica/login?msg=Cuenta+no+disponible');
        }
        req.clinica = clinica;
        req.rolClinica = req.session.clinicaRol || 'admin';
        req.esSoloLectura = estado === 'solo_lectura' && !esSoporte;
        req.doctorActual = null;

        if (req.rolClinica === 'doctor') {
            const doc = await DoctorClinica.findOne({ _id: req.session.doctorId, clinica_id: clinica._id });
            if (!doc || !doc.activo) return res.redirect('/mi-clinica/login');
            req.doctorActual = doc;
        }
        next();
    } catch (e) {
        res.redirect('/mi-clinica/login');
    }
}

function requerirActivoFin(req, res, next) {
    if (req.esSoloLectura) {
        req.session.alertaFinanzas = { tipo: 'error', texto: '🟡 Modo Solo Lectura: puedes consultar y exportar cobros, pero las modificaciones están pausadas.' };
        return res.redirect('/mi-clinica/finanzas');
    }
    next();
}

// ==========================================
// 2. PORTAL DEL PACIENTE PÚBLICO (/portal/:token)
//    Autenticación: 4 últimos dígitos cédula + N.º de paciente
// ==========================================
router.get('/portal/:token', async (req, res) => {
    try {
        const token = String(req.params.token || '').trim();
        const paciente = await PacienteClinica.findOne({ token_portal: token }).lean();
        if (!paciente) {
            return res.status(404).send('<div style="font-family:sans-serif;text-align:center;padding:48px"><h2>Enlace de portal no válido</h2><p>Solicita un nuevo enlace a tu consultorio.</p></div>');
        }

        const clinica = await Clinica.findById(paciente.clinica_id).lean();
        if (!clinica || obtenerEstadoCuentaNormalizado(clinica) === 'bloqueado') {
            return res.status(404).send('<div style="font-family:sans-serif;text-align:center;padding:48px"><h2>Portal no disponible</h2></div>');
        }

        const autorizado = req.session?.portalAutorizado?.[token] === String(paciente._id);
        const errorPortal = req.session?.errorPortal || '';
        if (req.session) delete req.session.errorPortal;

        if (!autorizado) {
            return res.render('portal_paciente', {
                autorizado: false,
                token,
                clinica,
                paciente: { nombre: paciente.nombre, tiene_cedula: ultimos4Cedula(paciente.cedula).length === 4 },
                historia: null,
                plan: null,
                proximaCita: null,
                resumenFinanciero: null,
                errorPortal
            });
        }

        const hoyEC = obtenerAhoraEcuador().fechaStr;
        const [historia, plan, proximaCita] = await Promise.all([
            HistoriaClinica.findOne({ clinica_id: clinica._id, paciente_id: paciente._id }).lean(),
            PlanPagoPaciente.findOne({ clinica_id: clinica._id, paciente_id: paciente._id }).lean(),
            CitaClinica.findOne({
                clinica_id: clinica._id,
                paciente_id: paciente._id,
                fecha: { $gte: hoyEC },
                estado: { $in: ['pendiente_confirmacion', 'confirmada'] }
            }).sort({ fecha: 1, hora_inicio: 1 }).lean()
        ]);

        let resumenFinanciero = null;
        if (plan && Number(plan.valor_total) > 0) {
            const totalAbonado = (plan.abonos || []).reduce((acc, a) => acc + Number(a.monto || 0), 0);
            const saldoPendiente = Math.max(0, Number(plan.valor_total) - totalAbonado);
            const pctPagado = Math.min(100, Math.round((totalAbonado / Number(plan.valor_total)) * 100));
            resumenFinanciero = { totalAbonado, saldoPendiente, pctPagado };
        }

        res.render('portal_paciente', {
            autorizado: true,
            token,
            clinica,
            paciente,
            historia: historia || { fotos: [], evoluciones: [], estado_tratamiento: 'activo' },
            plan,
            proximaCita,
            resumenFinanciero,
            errorPortal: ''
        });
    } catch (error) {
        console.error('❌ Error en /portal/:token:', error);
        res.status(500).send('Error cargando tu portal.');
    }
});

router.post('/portal/:token/verificar', async (req, res) => {
    try {
        const token = String(req.params.token || '').trim();
        const paciente = await PacienteClinica.findOne({ token_portal: token });
        if (!paciente) return res.redirect(`/portal/${token}`);

        // Verificar bloqueo temporal por 5 intentos fallidos (15 minutos)
        if (paciente.portal_bloqueado_hasta && new Date(paciente.portal_bloqueado_hasta) > new Date()) {
            const minRest = Math.ceil((new Date(paciente.portal_bloqueado_hasta).getTime() - Date.now()) / 60000);
            req.session.errorPortal = `Acceso bloqueado temporalmente por seguridad. Intenta nuevamente en ${minRest} minuto(s).`;
            return res.redirect(`/portal/${token}`);
        }

        const cedula4Esperada = ultimos4Cedula(paciente.cedula);
        if (!cedula4Esperada || !paciente.numero_paciente) {
            req.session.errorPortal = 'Tu consultorio aún debe registrar tu número de cédula en la ficha para habilitar el portal.';
            return res.redirect(`/portal/${token}`);
        }

        const cedula4Ingresada = ultimos4Cedula(req.body.ultimos4_cedula);
        const numPacIngresado = Number(String(req.body.numero_paciente || '').replace(/\D/g, ''));

        if (cedula4Ingresada === cedula4Esperada && numPacIngresado === Number(paciente.numero_paciente)) {
            paciente.portal_intentos_fallidos = 0;
            paciente.portal_bloqueado_hasta = null;
            await paciente.save();

            if (!req.session.portalAutorizado) req.session.portalAutorizado = {};
            req.session.portalAutorizado[token] = String(paciente._id);
            return res.redirect(`/portal/${token}`);
        }

        const intentos = Number(paciente.portal_intentos_fallidos || 0) + 1;
        if (intentos >= 5) {
            paciente.portal_intentos_fallidos = 0;
            paciente.portal_bloqueado_hasta = new Date(Date.now() + 15 * 60 * 1000);
            req.session.errorPortal = 'Superaste 5 intentos fallidos. Por seguridad tu acceso se pausó 15 minutos.';
        } else {
            paciente.portal_intentos_fallidos = intentos;
            req.session.errorPortal = `Datos incorrectos. Verifica los 4 últimos dígitos de tu cédula y tu N.º de paciente (intento ${intentos}/5).`;
        }
        await paciente.save();
        res.redirect(`/portal/${token}`);
    } catch (e) {
        res.redirect(`/portal/${req.params.token}`);
    }
});

router.get('/portal/:token/salir', (req, res) => {
    if (req.session?.portalAutorizado) delete req.session.portalAutorizado[req.params.token];
    res.redirect(`/portal/${req.params.token}`);
});

router.get('/portal/:token/pdf', async (req, res) => {
    try {
        const token = String(req.params.token || '').trim();
        const paciente = await PacienteClinica.findOne({ token_portal: token }).lean();
        if (!paciente || req.session?.portalAutorizado?.[token] !== String(paciente._id)) {
            return res.redirect(`/portal/${token}`);
        }

        const hoyEC = obtenerAhoraEcuador().fechaStr;
        const [clinica, historia, plan, proximaCita] = await Promise.all([
            Clinica.findById(paciente.clinica_id).lean(),
            HistoriaClinica.findOne({ clinica_id: paciente.clinica_id, paciente_id: paciente._id }).lean(),
            PlanPagoPaciente.findOne({ clinica_id: paciente.clinica_id, paciente_id: paciente._id }).lean(),
            CitaClinica.findOne({
                clinica_id: paciente.clinica_id,
                paciente_id: paciente._id,
                fecha: { $gte: hoyEC },
                estado: { $in: ['pendiente_confirmacion', 'confirmada'] }
            }).sort({ fecha: 1, hora_inicio: 1 }).lean()
        ]);

        await transmitirPdfPortalPaciente(res, { clinica, paciente, historia, plan, proximaCita });
    } catch (e) {
        console.error('❌ Error PDF portal paciente:', e);
        res.status(500).send('No se pudo generar el PDF.');
    }
});

// ==========================================
// 3. PANEL FINANCIERO, CUOTAS, COMISIONES Y RADAR >35 DÍAS
// ==========================================
router.get('/mi-clinica/finanzas', verificarSesionFinanzas, async (req, res) => {
    try {
        const c = req.clinica;
        const esAdmin = req.rolClinica === 'admin';
        const hoyEC = obtenerAhoraEcuador().fechaStr;
        const ymActual = hoyEC.slice(0, 7);

        const filtroPac = { clinica_id: c._id };
        if (!esAdmin) filtroPac.$or = [{ doctor_id: req.doctorActual._id }, { doctor_id: null }];

        const [pacientes, planes, historias, citasFuturas, doctores] = await Promise.all([
            PacienteClinica.find(filtroPac)
                .select('numero_paciente nombre telefono cedula token_portal estado ultima_interaccion doctor_id')
                .sort({ ultima_interaccion: -1 })
                .limit(200)
                .lean(),
            PlanPagoPaciente.find({ clinica_id: c._id }).lean(),
            HistoriaClinica.find({ clinica_id: c._id })
                .select('paciente_id estado_tratamiento evoluciones.fecha')
                .lean(),
            CitaClinica.find({
                clinica_id: c._id,
                fecha: { $gte: hoyEC },
                estado: { $in: ['pendiente_confirmacion', 'confirmada'] }
            }).select('paciente_id fecha').lean(),
            asegurarDoctorPrincipal(c)
        ]);

        const mapaPlanes = new Map(planes.map(pl => [String(pl.paciente_id), pl]));
        const mapaHistorias = new Map(historias.map(h => [String(h.paciente_id), h]));
        const pacientesConCitaFutura = new Set(citasFuturas.map(ci => String(ci.paciente_id || '')));

        let totalContratado = 0;
        let totalCobrado = 0;
        let cobradoMesActual = 0;
        const comisionesPorDoc = new Map(doctores.map(d => [String(d._id), {
            id: String(d._id),
            nombre: d.nombre,
            sillon: d.sillon,
            pct: Number(d.porcentaje_comision || 0),
            cobradoMes: 0
        }]));

        for (const pl of planes) {
            totalContratado += Number(pl.valor_total || 0);
            for (const ab of (pl.abonos || [])) {
                const monto = Number(ab.monto || 0);
                totalCobrado += monto;
                const ymAb = ab.fecha ? new Date(ab.fecha).toISOString().slice(0, 7) : '';
                if (ymAb === ymActual) {
                    cobradoMesActual += monto;
                    const docKey = String(ab.doctor_id || '');
                    if (comisionesPorDoc.has(docKey)) {
                        comisionesPorDoc.get(docKey).cobradoMes += monto;
                    }
                }
            }
        }
        const carteraPendiente = Math.max(0, totalContratado - totalCobrado);

        // Radar de retención: pacientes en tratamiento con >35 días sin evolución ni cita futura
        const ahoraMs = Date.now();
        const atrasados = [];
        const baseUrl = obtenerUrlBase(req);

        for (const p of pacientes) {
            const hist = mapaHistorias.get(String(p._id));
            const enTrat = hist?.estado_tratamiento === 'activo' || p.estado === 'en_tratamiento';
            if (!enTrat || pacientesConCitaFutura.has(String(p._id))) continue;

            const ultimaEv = hist?.evoluciones?.[0]?.fecha ? new Date(hist.evoluciones[0].fecha).getTime() : null;
            const refMs = ultimaEv || (p.ultima_interaccion ? new Date(p.ultima_interaccion).getTime() : ahoraMs);
            const diasSinControl = Math.floor((ahoraMs - refMs) / (1000 * 60 * 60 * 24));
            if (diasSinControl >= 35) {
                atrasados.push({ ...p, diasSinControl });
            }
        }

        const alerta = req.session.alertaFinanzas || null;
        delete req.session.alertaFinanzas;

        const opcionesDocs = doctores.map(d => `<option value="${d._id}">${esc(d.nombre)} (${esc(d.sillon)})</option>`).join('');

        const filasPacientes = pacientes.map(p => {
            const pl = mapaPlanes.get(String(p._id));
            const total = Number(pl?.valor_total || 0);
            const abonado = (pl?.abonos || []).reduce((acc, a) => acc + Number(a.monto || 0), 0);
            const saldo = Math.max(0, total - abonado);
            const pct = total > 0 ? Math.min(100, Math.round((abonado / total) * 100)) : 0;

            const tel = normalizarTelefonoEC(p.telefono);
            const urlPortal = `${baseUrl}/portal/${p.token_portal || ''}`;
            const msgPortal = `Hola ${p.nombre} 👋\n\nYa puedes revisar tu evolución de ortodoncia, tu estado de cuenta y descargar tu PDF en el Portal de Pacientes de *${c.nombre}*:\n\n🔗 ${urlPortal}\n\n🔐 *Tus claves de acceso:*\n• N.º de paciente: *${p.numero_paciente || 'Consultar'}*\n• Los *4 últimos dígitos* de tu cédula`;
            const linkWaPortal = tel ? `https://wa.me/${tel}?text=${encodeURIComponent(msgPortal)}` : '';

            const msgCobro = `Hola ${p.nombre}, te saludamos de *${c.nombre}*. Te recordamos tu cuota mensual de ortodoncia (${dinero(pl?.valor_cuota_mensual || 0)} · Saldo actual: ${dinero(saldo)}). Puedes ver tu detalle aquí: ${urlPortal}`;
            const linkWaCobro = tel && saldo > 0 ? `https://wa.me/${tel}?text=${encodeURIComponent(msgCobro)}` : '';

            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50/80 fila-fin" data-q="${esc(((p.numero_paciente || '') + ' ' + p.nombre + ' ' + (p.cedula || '')).toLowerCase())}">
                <td class="px-4 py-3.5">
                    <div class="flex items-center gap-1.5">
                        <span class="text-[10px] font-mono font-extrabold bg-[#0B1120] text-[#C5A059] px-1.5 py-0.5 rounded">#${p.numero_paciente || 'S/N'}</span>
                        <a href="/mi-clinica/paciente/${p._id}/expediente" class="font-bold text-xs text-slate-900 hover:underline">${esc(p.nombre)}</a>
                    </div>
                    <div class="text-[11px] font-mono text-slate-500 mt-0.5">${esc(p.telefono)}${p.cedula ? ` · CI: ${esc(p.cedula)}` : ' · ⚠️ Sin cédula'}</div>
                </td>
                <td class="px-4 py-3.5 text-xs">
                    ${total > 0 ? `
                        <div class="font-extrabold text-slate-900">${dinero(total)} <span class="text-[10px] font-normal text-slate-500">(${pl.numero_cuotas} cuotas de ${dinero(pl.valor_cuota_mensual)})</span></div>
                        <div class="w-40 h-1.5 bg-slate-200 rounded-full overflow-hidden mt-1">
                            <div class="bg-emerald-500 h-full" style="width:${pct}%"></div>
                        </div>
                        <div class="text-[10px] text-slate-500 mt-0.5">Abonado: <strong class="text-emerald-700">${dinero(abonado)}</strong> (${pct}%)</div>
                    ` : '<span class="text-[11px] text-slate-400 italic">Sin plan de cuotas</span>'}
                </td>
                <td class="px-4 py-3.5 text-right whitespace-nowrap">
                    <span class="font-extrabold text-xs ${saldo > 0 ? 'text-amber-700' : 'text-emerald-700'}">${dinero(saldo)}</span>
                </td>
                <td class="px-4 py-3.5 text-right whitespace-nowrap">
                    <div class="flex flex-wrap justify-end gap-1.5">
                        <button type="button" onclick="abrirModalPlan('${p._id}','${esc(p.nombre)}',${total},${Number(pl?.entrada_inicial || 0)},${Number(pl?.numero_cuotas || 12)},${Number(pl?.dia_pago_mensual || 5)},'${esc(pl?.concepto || 'Tratamiento Integral de Ortodoncia')}')" class="bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold px-2.5 py-1.5 rounded-lg">📝 Plan</button>
                        ${total > 0 ? `<button type="button" onclick="abrirModalAbono('${p._id}','${esc(p.nombre)}',${Number(pl?.valor_cuota_mensual || 0)})" class="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg">💵 Abono</button>` : ''}
                        ${linkWaCobro ? `<a href="${linkWaCobro}" target="_blank" title="Recordatorio de cuota por WhatsApp" class="bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold px-2 py-1.5 rounded-lg">🔔</a>` : ''}
                        ${linkWaPortal ? `<a href="${linkWaPortal}" target="_blank" title="Enviar enlace del Portal del Paciente por WhatsApp" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] text-[11px] font-bold px-2.5 py-1.5 rounded-lg">📲 Portal</a>` : ''}
                    </div>
                </td>
            </tr>`;
        }).join('') || '<tr><td colspan="4" class="p-8 text-center text-xs text-slate-400">No hay pacientes registrados todavía.</td></tr>';

        const bloqueAtrasados = atrasados.length > 0 ? `
            <div class="bg-amber-50 border border-amber-300 rounded-2xl p-5 mb-6">
                <h2 class="text-xs font-extrabold text-amber-950 uppercase tracking-wider mb-3">⚠️ Radar de Retención: ${atrasados.length} paciente(s) activos con más de 35 días sin control</h2>
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    ${atrasados.slice(0, 12).map(a => {
                        const tel = normalizarTelefonoEC(a.telefono);
                        const msg = `Hola ${a.nombre}, te saludamos de *${c.nombre}*. Notamos que han pasado ${a.diasSinControl} días desde tu último control de ortodoncia. ¡Agenda tu revisión para no retrasar tu tratamiento! 👉 ${baseUrl}/c/${c.slug}`;
                        return `
                        <div class="bg-white rounded-xl p-3 border border-amber-200 flex items-center justify-between gap-2 text-xs">
                            <div class="min-w-0">
                                <p class="font-bold text-slate-900 truncate">#${a.numero_paciente || ''} ${esc(a.nombre)}</p>
                                <p class="text-[11px] text-amber-800 font-semibold">${a.diasSinControl} días sin control</p>
                            </div>
                            ${tel ? `<a href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}" target="_blank" class="bg-emerald-600 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg whitespace-nowrap">📲 Recordar</a>` : ''}
                        </div>`;
                    }).join('')}
                </div>
            </div>` : '';

        const bloqueComisiones = esAdmin ? `
            <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 mb-6">
                <div class="flex items-center justify-between mb-3">
                    <h2 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">🦷 Liquidación de Comisiones por Doctor (${ymActual})</h2>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                    ${Array.from(comisionesPorDoc.values()).map(d => {
                        const comisionUSD = (d.cobradoMes * d.pct) / 100;
                        return `
                        <form action="/mi-clinica/finanzas/comision-doctor" method="POST" class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2">
                            <input type="hidden" name="doctor_id" value="${d.id}">
                            <div class="flex justify-between items-center">
                                <span class="font-extrabold text-slate-900">${esc(d.nombre)}</span>
                                <span class="text-[10px] text-slate-500">${esc(d.sillon)}</span>
                            </div>
                            <div class="flex justify-between text-[11px]">
                                <span class="text-slate-600">Cobrado mes: <strong>${dinero(d.cobradoMes)}</strong></span>
                                <span class="text-emerald-700 font-extrabold">Comisión: ${dinero(comisionUSD)}</span>
                            </div>
                            <div class="flex items-center gap-2 pt-1">
                                <label class="text-[10px] font-bold text-slate-500">% Acuerdo:</label>
                                <input type="number" name="porcentaje_comision" min="0" max="100" step="0.5" value="${d.pct}" class="w-20 border border-slate-300 bg-white rounded-lg px-2 py-1 text-xs font-bold">
                                <button type="submit" class="bg-[#0B1120] text-[#C5A059] text-[10px] font-bold px-2.5 py-1 rounded-lg">Guardar</button>
                            </div>
                        </form>`;
                    }).join('')}
                </div>
            </div>` : '';

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Finanzas y Portal Paciente | ${esc(c.nombre)}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
            <style>body { font-family: 'Inter', sans-serif; }</style>
        </head>
        <body class="bg-slate-100 min-h-screen text-slate-900 pb-14">
            <header class="bg-[#0B1120] text-white border-b-4 border-[#C5A059] sticky top-0 z-30 shadow-md">
                <div class="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3">
                        <a href="/mi-clinica/panel?tab=pacientes" class="bg-white/10 hover:bg-white/20 text-white text-xs font-bold px-3 py-2 rounded-xl">← Volver al Panel</a>
                        <div>
                            <h1 class="text-base font-extrabold">💰 Finanzas, Cuotas y Portal del Paciente</h1>
                            <p class="text-[11px] text-slate-300">${esc(c.nombre)} · Control de cartera, retención >35 días y comisiones</p>
                        </div>
                    </div>
                    <a href="/mi-clinica/finanzas/exportar-csv" class="bg-[#C5A059] hover:bg-amber-500 text-[#0B1120] text-xs font-extrabold px-4 py-2 rounded-xl">⬇️ CSV para Contador</a>
                </div>
            </header>

            <main class="max-w-7xl mx-auto px-4 pt-6">
                ${alerta ? `<div class="mb-5 px-4 py-3 rounded-xl text-xs font-bold border ${alerta.tipo === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}">${esc(alerta.texto)}</div>` : ''}

                <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                    <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase">Total Contratado</p>
                        <p class="text-2xl font-extrabold text-slate-900 mt-1">${dinero(totalContratado)}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs">
                        <p class="text-[10px] font-bold text-emerald-600 uppercase">Total Cobrado</p>
                        <p class="text-2xl font-extrabold text-emerald-700 mt-1">${dinero(totalCobrado)}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-amber-200 shadow-xs">
                        <p class="text-[10px] font-bold text-amber-600 uppercase">Cartera por Cobrar</p>
                        <p class="text-2xl font-extrabold text-amber-700 mt-1">${dinero(carteraPendiente)}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-indigo-200 shadow-xs">
                        <p class="text-[10px] font-bold text-indigo-600 uppercase">Cobrado Mes (${ymActual})</p>
                        <p class="text-2xl font-extrabold text-indigo-800 mt-1">${dinero(cobradoMesActual)}</p>
                    </div>
                </div>

                ${bloqueAtrasados}
                ${bloqueComisiones}

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                    <div class="p-4 border-b border-slate-100 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <h2 class="text-xs font-extrabold uppercase text-slate-800">Estado de Cuenta y Envío de Portal por Paciente</h2>
                        <input type="text" id="buscarFin" onkeyup="filtrarFin()" placeholder="🔍 Buscar por ficha, nombre o cédula..." class="w-full sm:w-72 border border-slate-300 bg-white rounded-xl px-3 py-1.5 text-xs">
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase">
                                    <th class="px-4 py-3">Paciente / Ficha</th>
                                    <th class="px-4 py-3">Plan de Pagos y Avance</th>
                                    <th class="px-4 py-3 text-right">Saldo Pendiente</th>
                                    <th class="px-4 py-3 text-right">Acciones y Portal</th>
                                </tr>
                            </thead>
                            <tbody>${filasPacientes}</tbody>
                        </table>
                    </div>
                </div>
            </main>

            <!-- Modal Plan de Pagos -->
            <div id="modalPlan" class="hidden fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4">
                <div class="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl">
                    <div class="flex justify-between items-center pb-3 mb-4 border-b border-slate-100">
                        <h3 id="titPlan" class="text-sm font-extrabold text-slate-900">Configurar Plan de Cuotas</h3>
                        <button type="button" onclick="document.getElementById('modalPlan').classList.add('hidden')" class="text-slate-400 font-bold text-lg">✕</button>
                    </div>
                    <form id="formPlan" method="POST" class="space-y-3 text-xs">
                        <div><label class="block font-bold text-slate-600 uppercase mb-1">Concepto</label><input type="text" name="concepto" id="pConcepto" required class="w-full border border-slate-300 rounded-xl p-2.5"></div>
                        <div class="grid grid-cols-2 gap-3">
                            <div><label class="block font-bold text-slate-600 uppercase mb-1">Valor Total (USD) *</label><input type="number" step="0.01" min="1" name="valor_total" id="pTotal" required class="w-full border border-slate-300 rounded-xl p-2.5 font-bold"></div>
                            <div><label class="block font-bold text-slate-600 uppercase mb-1">Entrada Inicial</label><input type="number" step="0.01" min="0" name="entrada_inicial" id="pEntrada" value="0" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold"></div>
                        </div>
                        <div class="grid grid-cols-2 gap-3">
                            <div><label class="block font-bold text-slate-600 uppercase mb-1">N.º de Cuotas</label><input type="number" min="1" max="48" name="numero_cuotas" id="pCuotas" value="12" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold"></div>
                            <div><label class="block font-bold text-slate-600 uppercase mb-1">Día de Pago Mensual</label><input type="number" min="1" max="28" name="dia_pago_mensual" id="pDia" value="5" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold"></div>
                        </div>
                        <label class="flex items-center gap-2 font-bold text-emerald-800 pt-1 cursor-pointer">
                            <input type="checkbox" name="registrar_entrada_abono" value="1">
                            <span>Registrar la entrada inicial como primer abono ahora</span>
                        </label>
                        <div class="flex justify-end gap-2 pt-3 border-t border-slate-100">
                            <button type="button" onclick="document.getElementById('modalPlan').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-100 font-bold">Cancelar</button>
                            <button type="submit" class="px-5 py-2 rounded-xl bg-[#0B1120] text-[#C5A059] font-extrabold">💾 Guardar Plan</button>
                        </div>
                    </form>
                </div>
            </div>

            <!-- Modal Registrar Abono -->
            <div id="modalAbono" class="hidden fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4">
                <div class="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl">
                    <div class="flex justify-between items-center pb-3 mb-4 border-b border-slate-100">
                        <h3 id="titAbono" class="text-sm font-extrabold text-slate-900">Registrar Abono</h3>
                        <button type="button" onclick="document.getElementById('modalAbono').classList.add('hidden')" class="text-slate-400 font-bold text-lg">✕</button>
                    </div>
                    <form id="formAbono" method="POST" class="space-y-3 text-xs">
                        <div class="grid grid-cols-2 gap-3">
                            <div><label class="block font-bold text-slate-600 uppercase mb-1">Monto (USD) *</label><input type="number" step="0.01" min="0.5" name="monto" id="aMonto" required class="w-full border border-slate-300 rounded-xl p-2.5 font-extrabold text-emerald-700"></div>
                            <div>
                                <label class="block font-bold text-slate-600 uppercase mb-1">Método de Pago</label>
                                <select name="metodo" class="w-full border border-slate-300 rounded-xl p-2.5 bg-white font-bold">
                                    <option value="Efectivo">Efectivo</option>
                                    <option value="Transferencia">Transferencia</option>
                                    <option value="Tarjeta">Tarjeta</option>
                                </select>
                            </div>
                        </div>
                        <div>
                            <label class="block font-bold text-slate-600 uppercase mb-1">Doctor que realizó el control (para comisión)</label>
                            <select name="doctor_id" class="w-full border border-slate-300 rounded-xl p-2.5 bg-white font-bold">${opcionesDocs}</select>
                        </div>
                        <div><label class="block font-bold text-slate-600 uppercase mb-1">Referencia / Comprobante (Opcional)</label><input type="text" name="referencia" placeholder="Ej: Transf. Pichincha #8492 / Cuota 3" class="w-full border border-slate-300 rounded-xl p-2.5"></div>
                        <div class="flex justify-end gap-2 pt-3 border-t border-slate-100">
                            <button type="button" onclick="document.getElementById('modalAbono').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-100 font-bold">Cancelar</button>
                            <button type="submit" class="px-5 py-2 rounded-xl bg-emerald-600 text-white font-extrabold">✅ Registrar Abono</button>
                        </div>
                    </form>
                </div>
            </div>

            <script>
                function filtrarFin() {
                    const q = (document.getElementById('buscarFin').value || '').toLowerCase();
                    document.querySelectorAll('.fila-fin').forEach(tr => {
                        tr.style.display = !q || (tr.dataset.q || '').includes(q) ? '' : 'none';
                    });
                }
                function abrirModalPlan(id, nom, tot, ent, cuo, dia, conc) {
                    document.getElementById('titPlan').textContent = 'Plan de Cuotas — ' + nom;
                    document.getElementById('formPlan').action = '/mi-clinica/paciente/' + id + '/plan-pago';
                    document.getElementById('pConcepto').value = conc || 'Tratamiento Integral de Ortodoncia';
                    document.getElementById('pTotal').value = tot || '';
                    document.getElementById('pEntrada').value = ent || 0;
                    document.getElementById('pCuotas').value = cuo || 12;
                    document.getElementById('pDia').value = dia || 5;
                    document.getElementById('modalPlan').classList.remove('hidden');
                }
                function abrirModalAbono(id, nom, cuota) {
                    document.getElementById('titAbono').textContent = 'Registrar Abono — ' + nom;
                    document.getElementById('formAbono').action = '/mi-clinica/paciente/' + id + '/abono';
                    document.getElementById('aMonto').value = cuota > 0 ? cuota : '';
                    document.getElementById('modalAbono').classList.remove('hidden');
                }
            </script>
        </body>
        </html>`);
    } catch (error) {
        console.error('❌ Error en /mi-clinica/finanzas:', error);
        res.redirect('/mi-clinica/panel');
    }
});

// Guardar / actualizar Plan de Pagos
router.post('/mi-clinica/paciente/:id/plan-pago', verificarSesionFinanzas, requerirActivoFin, async (req, res) => {
    try {
        const valorTotal = Math.max(1, Number(req.body.valor_total || 0));
        const entrada = Math.max(0, Math.min(valorTotal, Number(req.body.entrada_inicial || 0)));
        const numCuotas = Math.max(1, Math.min(48, Number(req.body.numero_cuotas || 12)));
        const cuotaMensual = Number(((valorTotal - entrada) / numCuotas).toFixed(2));
        const diaPago = Math.max(1, Math.min(28, Number(req.body.dia_pago_mensual || 5)));

        const paciente = await PacienteClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id });
        if (paciente) {
            if (!paciente.token_portal) paciente.token_portal = generarTokenPortal();
            if (!paciente.numero_paciente) paciente.numero_paciente = await obtenerSiguienteNumeroPaciente(req.clinica._id);
            await paciente.save();
        }

        const update = {
            $set: {
                concepto: String(req.body.concepto || 'Tratamiento Integral de Ortodoncia').trim(),
                valor_total: valorTotal,
                entrada_inicial: entrada,
                numero_cuotas: numCuotas,
                valor_cuota_mensual: cuotaMensual,
                dia_pago_mensual: diaPago
            }
        };

        if (req.body.registrar_entrada_abono === '1' && entrada > 0) {
            update.$push = {
                abonos: {
                    fecha: new Date(),
                    monto: entrada,
                    metodo: 'Efectivo',
                    referencia: 'Entrada inicial',
                    doctor_id: req.doctorActual?._id || null,
                    registrado_por: req.doctorActual ? req.doctorActual.nombre : (req.clinica.responsable || req.clinica.nombre)
                }
            };
        }

        await PlanPagoPaciente.findOneAndUpdate(
            { clinica_id: req.clinica._id, paciente_id: req.params.id },
            update,
            { upsert: true }
        );

        req.session.alertaFinanzas = { tipo: 'ok', texto: `✅ Plan de pagos guardado (${dinero(valorTotal)} · ${numCuotas} cuotas de ${dinero(cuotaMensual)}).` };
        res.redirect('/mi-clinica/finanzas');
    } catch (e) {
        req.session.alertaFinanzas = { tipo: 'error', texto: 'No se pudo guardar el plan de pagos.' };
        res.redirect('/mi-clinica/finanzas');
    }
});

// Registrar abono
router.post('/mi-clinica/paciente/:id/abono', verificarSesionFinanzas, requerirActivoFin, async (req, res) => {
    try {
        const monto = Math.max(0.01, Number(req.body.monto || 0));
        await PlanPagoPaciente.findOneAndUpdate(
            { clinica_id: req.clinica._id, paciente_id: req.params.id },
            {
                $push: {
                    abonos: {
                        fecha: new Date(),
                        monto,
                        metodo: String(req.body.metodo || 'Efectivo').trim(),
                        referencia: String(req.body.referencia || '').trim(),
                        doctor_id: req.body.doctor_id || req.doctorActual?._id || null,
                        registrado_por: req.doctorActual ? req.doctorActual.nombre : (req.clinica.responsable || req.clinica.nombre)
                    }
                }
            }
        );
        req.session.alertaFinanzas = { tipo: 'ok', texto: `✅ Abono de ${dinero(monto)} registrado correctamente.` };
        res.redirect('/mi-clinica/finanzas');
    } catch (e) {
        req.session.alertaFinanzas = { tipo: 'error', texto: 'No se pudo registrar el abono.' };
        res.redirect('/mi-clinica/finanzas');
    }
});

// Actualizar % de comisión por doctor
router.post('/mi-clinica/finanzas/comision-doctor', verificarSesionFinanzas, requerirActivoFin, async (req, res) => {
    try {
        if (req.rolClinica !== 'admin') return res.redirect('/mi-clinica/finanzas');
        const pct = Math.max(0, Math.min(100, Number(req.body.porcentaje_comision || 0)));
        await DoctorClinica.updateOne({ _id: req.body.doctor_id, clinica_id: req.clinica._id }, { $set: { porcentaje_comision: pct } });
        req.session.alertaFinanzas = { tipo: 'ok', texto: '✅ Porcentaje de comisión actualizado.' };
    } catch (e) {}
    res.redirect('/mi-clinica/finanzas');
});

// Exportar CSV de cobros para contador (disponible incluso en Solo Lectura)
router.get('/mi-clinica/finanzas/exportar-csv', verificarSesionFinanzas, async (req, res) => {
    try {
        const [planes, pacientes, doctores] = await Promise.all([
            PlanPagoPaciente.find({ clinica_id: req.clinica._id }).lean(),
            PacienteClinica.find({ clinica_id: req.clinica._id }).select('numero_paciente nombre cedula').lean(),
            DoctorClinica.find({ clinica_id: req.clinica._id }).select('nombre').lean()
        ]);

        const mapPac = new Map(pacientes.map(p => [String(p._id), p]));
        const mapDoc = new Map(doctores.map(d => [String(d._id), d.nombre]));
        const limpiar = (v) => `"${String(v || '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;

        const filas = [['Fecha', 'N_Ficha', 'Paciente', 'Cedula', 'Concepto', 'Metodo', 'Referencia', 'Monto_USD', 'Doctor'].join(';')];
        for (const pl of planes) {
            const p = mapPac.get(String(pl.paciente_id)) || {};
            for (const ab of (pl.abonos || [])) {
                filas.push([
                    ab.fecha ? new Date(ab.fecha).toISOString().slice(0, 10) : '',
                    p.numero_paciente || '',
                    limpiar(p.nombre),
                    limpiar(p.cedula),
                    limpiar(pl.concepto),
                    limpiar(ab.metodo),
                    limpiar(ab.referencia),
                    Number(ab.monto || 0).toFixed(2),
                    limpiar(mapDoc.get(String(ab.doctor_id || '')) || ab.registrado_por || '')
                ].join(';'));
            }
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="Cobros_${req.clinica.slug}.csv"`);
        res.send('\uFEFF' + filas.join('\r\n'));
    } catch (e) {
        res.status(500).send('Error exportando cobros.');
    }
});

module.exports = router;