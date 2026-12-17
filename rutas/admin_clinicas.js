const express = require('express');
const router = express.Router();
const {
    Usuario,
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    BloqueoAgenda,
    HistoriaClinica,
    PlanPagoPaciente,
    CotizacionClinica,
    ConsentimientoClinica,
    ConfiguracionGlobal,
    Solicitud,
    hashPassword,
    generarPasswordTemporal
} = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');
const {
    cloudinaryEstaConfigurado,
    manejarSubidaImagen,
    subirImagenCloudinary,
    eliminarImagenCloudinary
} = require('../utilidades/cloudinary');
const { asegurarDoctorPrincipal } = require('../utilidades/agenda');
const {
    COSTO_ESTIMADO_POR_CREDITO_USD,
    TOPE_GLOBAL_DEFAULT,
    obtenerDefaultsNivel,
    obtenerEstadoCuentaNormalizado,
    normalizarNombreQB,
    invalidarCacheConfigGlobal,
    obtenerConfigGlobal,
    calcularSaldoCreditosMemoria,
    obtenerComprasQuickBooks180Dias
} = require('../utilidades/creditos');
const { sincronizarClinicaEnCRM } = require('../utilidades/sync_crm');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function crearSlugLimpio(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 45) || 'clinica';
}

function normalizarTelefonoEC(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) {
        limpio = '593' + limpio.substring(1);
    }
    return limpio;
}

function obtenerUrlBase(req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    return `${proto}://${req.get('host')}`;
}

function formatearFechaCorta(fecha) {
    if (!fecha) return '';
    const d = new Date(fecha);
    if (isNaN(d.getTime())) return '';
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}`;
}

async function intentarEnviarWhatsAppMeta(telefono, texto) {
    if (!process.env.WHATSAPP_TOKEN || !process.env.PHONE_NUMBER_ID || !telefono) {
        return { enviado: false, motivo: 'WhatsApp API no configurado en variables de entorno.' };
    }
    try {
        const res = await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: telefono,
                type: 'text',
                text: { body: texto }
            })
        });
        const data = await res.json();
        if (res.ok && !data.error) return { enviado: true, motivo: 'Enviado por Meta WhatsApp API.' };
        return { enviado: false, motivo: data.error?.message || 'Restricción de ventana 24h de Meta API.' };
    } catch (e) {
        return { enviado: false, motivo: 'Error de red enviando por API.' };
    }
}

function armarMensajeCredenciales({ nombre, responsable, urlPublica, urlLogin, usuario, passwordTemp, nivelNombre, creditosLimite }) {
    return `¡Hola ${responsable || nombre}! 🎉\n\nBienvenido al *Ecosistema Clínico e IA de Forestadent Ecuador* (${nivelNombre} · ${creditosLimite} créditos IA/mes incluidos).\n\nYa activamos tu cuenta para *${nombre}*:\n\n🌐 *Tu Página Pública con Asistente IA y Agenda:*\n${urlPublica}\n\n🔐 *Tu Panel Privado (Agenda, Pacientes, QR y Logo):*\n${urlLogin}\n\n👤 *Usuario Admin:* ${usuario}\n🔑 *Contraseña temporal:* ${passwordTemp}\n\n⚠️ Por seguridad, al ingresar por primera vez el sistema te pedirá crear tu contraseña definitiva.\n\n¡Éxitos con tu nuevo ecosistema inteligente!`;
}

// ==========================================
// 1. PANEL PRINCIPAL DE CLÍNICAS + CONTROL PRESUPUESTO + RADAR QB 180D
// ==========================================
router.get('/admin/clinicas', async (req, res) => {
    try {
        const crmIdParam = String(req.query.crm_id || '').trim();
        const buscarInicial = String(req.query.buscar || '').trim();

        const [
            clinicas,
            solicitudesPendientes,
            conteosPacientes,
            conteosDoctores,
            conteosFotos,
            cfgGlobal,
            datosQB,
            crmOrigen
        ] = await Promise.all([
            Clinica.find().sort({ fecha_creacion: -1 }).lean(),
            Solicitud.find({
                contenido_texto: /SOLICITUD PANEL IA/i,
                estado_atencion: { $ne: 'atendido' }
            }).sort({ fecha: -1 }).limit(20).lean(),
            PacienteClinica.aggregate([{ $group: { _id: '$clinica_id', total: { $sum: 1 } } }]),
            DoctorClinica.aggregate([{ $group: { _id: '$clinica_id', total: { $sum: 1 } } }]),
            HistoriaClinica.aggregate([
                { $project: { clinica_id: 1, n: { $size: { $ifNull: ['$fotos', []] } } } },
                { $group: { _id: '$clinica_id', total: { $sum: '$n' } } }
            ]),
            obtenerConfigGlobal(),
            obtenerComprasQuickBooks180Dias(),
            /^[a-f0-9]{24}$/i.test(crmIdParam) ? Usuario.findById(crmIdParam).lean() : Promise.resolve(null)
        ]);

        // Valores precargados cuando viene desde el botón "Crear Clínica" en CRM Doctores
        const preNombre = crmOrigen
            ? (crmOrigen.institucion && crmOrigen.institucion.trim() ? crmOrigen.institucion.trim() : `Consultorio ${crmOrigen.nombre_whatsapp || ''}`.trim())
            : '';
        const preResponsable = crmOrigen ? (crmOrigen.nombre_whatsapp || '').trim() : '';
        const preTelefono = crmOrigen ? (crmOrigen.telefono || '').trim() : '';
        const preCiudad = crmOrigen ? (crmOrigen.ciudad || 'Quito').trim() : 'Quito';
        const preTipoRaw = String(crmOrigen?.tipo_establecimiento || 'consultorio').toLowerCase();
        const preTipo = (preTipoRaw === 'clínica' || preTipoRaw === 'clinica')
            ? 'clinica'
            : (preTipoRaw === 'universidad' ? 'universidad' : 'consultorio');

        const mapaPacientes = {};
        let totalPacientesRed = 0;
        for (const item of conteosPacientes) {
            mapaPacientes[String(item._id)] = item.total;
            totalPacientesRed += item.total;
        }

        const mapaDoctores = {};
        for (const item of conteosDoctores) mapaDoctores[String(item._id)] = item.total;

        const mapaFotos = {};
        let totalFotosRed = 0;
        for (const item of conteosFotos) {
            mapaFotos[String(item._id)] = item.total;
            totalFotosRed += item.total;
        }

        let activasCount = 0;
        let soloLecturaCount = 0;
        let topCount = 0;
        let creditosMesRed = 0;

        for (const c of clinicas) {
            const est = obtenerEstadoCuentaNormalizado(c);
            if (est === 'activo') activasCount++;
            else if (est === 'solo_lectura') soloLecturaCount++;

            const saldo = calcularSaldoCreditosMemoria(c);
            if (saldo.es_top) topCount++;
            if (!saldo.tiene_clave_propia) creditosMesRed += saldo.usados;
        }

        const topeGlobalIA = Number(cfgGlobal.tope_global_ia_mes || TOPE_GLOBAL_DEFAULT);
        const pctGlobalIA = topeGlobalIA > 0 ? Math.min(100, Math.round((creditosMesRed / topeGlobalIA) * 100)) : 0;
        const gastoEstimadoUSD = (creditosMesRed * COSTO_ESTIMADO_POR_CREDITO_USD).toFixed(2);
        const baseUrl = obtenerUrlBase(req);
        const cloudActivo = cloudinaryEstaConfigurado();
        const alertaCredenciales = req.session.ultimaCredencialCreada || null;
        delete req.session.ultimaCredencialCreada;

        const datalistQB = datosQB.listaClientes
            .map(nombre => `<option value="${esc(nombre)}"></option>`)
            .join('');

        const bloqueAlertaCredenciales = alertaCredenciales ? `
        <div class="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-6 mb-6 shadow-md">
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
                <div>
                    <h3 class="text-base font-extrabold text-emerald-950">✅ Cuenta lista y sincronizada al CRM: ${esc(alertaCredenciales.nombre)}</h3>
                    <p class="text-xs text-emerald-700 font-semibold mt-0.5">${esc(alertaCredenciales.estadoEnvioMeta)}</p>
                    ${alertaCredenciales.avisoLogo ? `<p class="text-xs text-amber-800 font-bold mt-1">⚠️ ${esc(alertaCredenciales.avisoLogo)}</p>` : ''}
                </div>
                <div class="flex flex-wrap gap-2">
                    ${alertaCredenciales.telefono ? `
                    <a href="https://wa.me/${esc(alertaCredenciales.telefono)}?text=${encodeURIComponent(alertaCredenciales.mensajeWhatsApp)}" target="_blank" class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold px-4 py-2.5 rounded-xl shadow-xs transition">
                        📲 Enviar Credenciales por WhatsApp
                    </a>` : ''}
                    <button type="button" onclick="copiarMensajeCredenciales()" class="bg-forestaDark hover:bg-slate-800 text-white text-xs font-extrabold px-4 py-2.5 rounded-xl shadow-xs transition">
                        📋 Copiar Mensaje Completo
                    </button>
                </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs bg-white p-4 rounded-xl border border-emerald-200">
                <div><span class="text-slate-400 font-bold block uppercase text-[10px]">Usuario Admin</span><span class="font-mono font-extrabold text-sm text-slate-900">${esc(alertaCredenciales.usuario)}</span></div>
                <div><span class="text-slate-400 font-bold block uppercase text-[10px]">Clave Temporal</span><span class="font-mono font-extrabold text-sm text-emerald-700">${esc(alertaCredenciales.passwordTemp)}</span></div>
                <div><span class="text-slate-400 font-bold block uppercase text-[10px]">Web Pública IA</span><a href="${esc(alertaCredenciales.urlPublica)}" target="_blank" class="text-sky-700 underline font-semibold break-all">${esc(alertaCredenciales.urlPublica)}</a></div>
                <div><span class="text-slate-400 font-bold block uppercase text-[10px]">Panel del Doctor</span><a href="${esc(alertaCredenciales.urlLogin)}" target="_blank" class="text-sky-700 underline font-semibold break-all">${esc(alertaCredenciales.urlLogin)}</a></div>
            </div>
            <textarea id="textoCredencialesCopiar" class="hidden">${esc(alertaCredenciales.mensajeWhatsApp)}</textarea>
        </div>` : '';

        const bloqueSolicitudes = solicitudesPendientes.length > 0 ? `
        <div class="bg-amber-50/80 border border-amber-200 rounded-2xl p-6 mb-6 shadow-xs">
            <h2 class="text-sm font-extrabold text-amber-950 uppercase tracking-wide mb-3">🚀 Solicitudes Pendientes desde el Chat Web (${solicitudesPendientes.length})</h2>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                ${solicitudesPendientes.map(s => `
                <div class="bg-white rounded-xl p-4 border border-amber-200 flex flex-col justify-between gap-3 shadow-xs">
                    <div>
                        <div class="flex items-center justify-between gap-2">
                            <p class="font-bold text-sm text-slate-900">${esc(s.nombre_cliente || 'Sin nombre')}</p>
                            <span class="text-[11px] font-mono text-slate-500">${esc(s.telefono_cliente || '')}</span>
                        </div>
                        <p class="text-xs text-slate-600 mt-2 whitespace-pre-line line-clamp-4">${esc(s.contenido_texto || '')}</p>
                    </div>
                    <div class="flex gap-2 pt-2 border-t border-slate-100">
                        <button type="button" class="btn-cargar-solicitud flex-1 bg-forestaGold hover:bg-amber-600 text-forestaDark hover:text-white text-xs font-extrabold py-2 px-3 rounded-xl transition" data-id="${esc(s._id)}" data-nombre="${esc(s.nombre_cliente || '')}" data-telefono="${esc(s.telefono_cliente || '')}">
                            ⚡ Cargar para Aprobar
                        </button>
                        <form action="/admin/clinicas/descartar-solicitud/${esc(s._id)}" method="POST">
                            <button type="submit" class="bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold py-2 px-3 rounded-xl transition">Ocultar</button>
                        </form>
                    </div>
                </div>`).join('')}
            </div>
        </div>` : '';

        const filasClinicas = clinicas.length > 0 ? clinicas.map(c => {
            const idStr = String(c._id);
            const totalPac = mapaPacientes[idStr] || 0;
            const totalDocs = mapaDoctores[idStr] || 1;
            const fotosActivas = mapaFotos[idStr] || 0;
            const saldo = calcularSaldoCreditosMemoria(c);
            const estado = obtenerEstadoCuentaNormalizado(c);
            const urlPub = `${baseUrl}/c/${c.slug}`;

            const badgeNivel = saldo.es_top
                ? '<span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">👑 TOP</span>'
                : '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">⭐ REGULAR</span>';

            let badgeEstado = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">🟢 Activa</span>';
            if (estado === 'solo_lectura') {
                badgeEstado = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300 uppercase">🟡 Solo Lectura</span>';
            } else if (estado === 'bloqueado') {
                badgeEstado = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 uppercase">🔴 Bloqueada</span>';
            }

            const qbKey = normalizarNombreQB(c.cliente_quickbooks);
            let bloqueQB = '<span class="text-[11px] text-slate-400 italic">Sin vincular QB</span>';
            if (qbKey) {
                const infoQB = datosQB.mapa[qbKey];
                if (infoQB && infoQB.total_180d > 0) {
                    bloqueQB = `
                        <div class="font-extrabold text-xs text-emerald-700">$${infoQB.total_180d.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                        <div class="text-[10px] text-slate-500">Últ: ${formatearFechaCorta(infoQB.ultima_compra)} · ${infoQB.movimientos} mov.</div>
                    `;
                } else {
                    bloqueQB = `
                        <span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-red-50 text-red-700 border border-red-200">⚠️ $0 en 180d</span>
                        <div class="text-[10px] text-slate-400 truncate max-w-[140px]" title="${esc(c.cliente_quickbooks)}">${esc(c.cliente_quickbooks)}</div>
                    `;
                }
            }

            const avatarLogo = c.logo_url
                ? `<img src="${esc(c.logo_url)}" alt="Logo" class="w-10 h-10 rounded-xl object-contain bg-white border border-slate-200 p-0.5 flex-shrink-0">`
                : `<div class="w-10 h-10 rounded-xl bg-forestaDark text-forestaGold font-extrabold text-sm flex items-center justify-center flex-shrink-0">${esc((c.nombre || 'C').charAt(0).toUpperCase())}</div>`;

            const colorBarra = saldo.porcentaje >= 90 ? 'bg-red-500' : saldo.porcentaje >= 70 ? 'bg-amber-500' : 'bg-emerald-500';
            const filtroTexto = `${c.nombre || ''} ${c.responsable || ''} ${c.usuario_acceso || ''} ${c.ciudad || ''} ${c.cliente_quickbooks || ''}`.toLowerCase();

            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-clinica" data-busqueda="${esc(filtroTexto)}">
                <td class="px-4 py-3.5">
                    <div class="flex items-start gap-3">
                        ${avatarLogo}
                        <div>
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="font-bold text-sm text-slate-900">${esc(c.nombre)}</span>
                                ${badgeNivel}
                            </div>
                            <div class="text-xs text-slate-500">${esc(c.responsable || '')} · ${esc(c.ciudad)} · 🦷 ${totalDocs} sillón(es)</div>
                            <div class="mt-1 flex items-center gap-2 flex-wrap text-[11px]">
                                <span class="font-mono text-slate-500">User: <strong class="text-slate-800">${esc(c.usuario_acceso)}</strong></span>
                                <a href="${esc(urlPub)}" target="_blank" class="text-sky-700 hover:underline font-semibold">/c/${esc(c.slug)} ↗</a>
                            </div>
                        </div>
                    </div>
                </td>
                <td class="px-4 py-3.5">
                    <div class="w-36">
                        <div class="flex justify-between text-[11px] font-bold mb-1">
                            <span class="text-slate-700">IA: ${saldo.usados}/${saldo.limite}</span>
                            <span class="text-slate-400">${saldo.porcentaje}%</span>
                        </div>
                        <div class="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mb-1.5">
                            <div class="${colorBarra} h-full" style="width:${saldo.porcentaje}%"></div>
                        </div>
                        <div class="text-[10px] text-slate-500">📸 Fotos: <strong>${fotosActivas}/${saldo.limite_fotos}</strong> · 👥 ${totalPac} pac.</div>
                    </div>
                </td>
                <td class="px-4 py-3.5 text-left whitespace-nowrap">
                    ${bloqueQB}
                </td>
                <td class="px-4 py-3.5 text-center whitespace-nowrap">${badgeEstado}</td>
                <td class="px-4 py-3.5">
                    <div class="flex flex-wrap gap-1.5 justify-end">
                        <form action="/admin/clinicas/soporte/${esc(idStr)}" method="POST">
                            <button type="submit" title="Entrar al panel de esta clínica como Soporte" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-50 text-indigo-800 hover:bg-indigo-100 border border-indigo-200 transition">🛠️ Soporte</button>
                        </form>
                        <button
                            type="button"
                            class="btn-gestionar px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-sky-50 text-sky-800 hover:bg-sky-100 border border-sky-200 transition"
                            data-id="${esc(idStr)}"
                            data-nombre="${esc(c.nombre)}"
                            data-nivel="${esc(saldo.nivel)}"
                            data-estado="${esc(estado)}"
                            data-creditos="${esc(saldo.limite)}"
                            data-fotos="${esc(saldo.limite_fotos)}"
                            data-qb="${esc(c.cliente_quickbooks || '')}"
                            data-wa-api="${c.modulos_erp?.whatsapp_api ? '1' : '0'}"
                            data-nota="${esc(c.nota_admin || '')}"
                        >
                            ⚙️ Gestionar
                        </button>
                        <form action="/admin/clinicas/nivel/${esc(idStr)}" method="POST">
                            <button type="submit" title="Alternar Regular 250 / Top 500" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${saldo.es_top ? 'bg-slate-100 text-slate-700 hover:bg-slate-200' : 'bg-amber-100 text-amber-900 hover:bg-amber-200'} transition">
                                ${saldo.es_top ? '↓ Regular' : '👑 Subir Top'}
                            </button>
                        </form>
                        <form action="/admin/clinicas/reset-clave/${esc(idStr)}" method="POST" onsubmit="return confirm('¿Generar nueva clave temporal para ${esc(c.nombre)}?');">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-forestaDark text-white hover:bg-slate-800 transition">🔑</button>
                        </form>
                        <form action="/admin/clinicas/eliminar/${esc(idStr)}" method="POST" onsubmit="return confirm('¿Eliminar definitivamente ${esc(c.nombre)} y todos sus datos y fotos?');">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 transition">🗑</button>
                        </form>
                    </div>
                </td>
            </tr>`;
        }).join('') : `
            <tr><td colspan="5" class="p-10 text-center text-sm text-slate-400">Todavía no has creado ninguna clínica aliada.</td></tr>
        `;

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Torre de Control Clínicas ERP | Forestadent Ecuador</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}

            <datalist id="listaClientesQB">${datalistQB}</datalist>

            <div class="max-w-7xl mx-auto pb-12">
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Gobernanza ERP & IA</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Clínicas, Doctores & Universidades</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Sincronizado con CRM Doctores · Niveles Regular (250 cr.) / Top (500 cr.) y radar QuickBooks (180 días).</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        ${cloudActivo
                            ? '<span class="text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-3 py-1.5 rounded-full">☁️ Cloudinary Activo</span>'
                            : '<span class="text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 px-3 py-1.5 rounded-full">⏳ Cloudinary pendiente</span>'}
                        <a href="/admin/clientes" class="bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-bold px-3.5 py-2 rounded-xl shadow-xs transition">👥 Ver CRM Doctores</a>
                        <a href="/mi-clinica/login" target="_blank" class="bg-forestaDark hover:bg-slate-800 text-forestaGold text-xs font-bold px-4 py-2 rounded-xl shadow-xs transition">🔐 Login de Doctores ↗</a>
                    </div>
                </div>

                <!-- KPIs + Medidor Global de Presupuesto $20/mes -->
                <div class="grid grid-cols-2 lg:grid-cols-5 gap-4 mb-6">
                    <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Cuentas / Top</p>
                        <p class="text-2xl font-extrabold text-slate-900 mt-1">${clinicas.length} <span class="text-xs font-bold text-amber-600">(${topCount} Top)</span></p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs">
                        <p class="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">🟢 Activas / 🟡 Lectura</p>
                        <p class="text-2xl font-extrabold text-emerald-700 mt-1">${activasCount} <span class="text-xs font-bold text-amber-600">/ ${soloLecturaCount}</span></p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-sky-200 shadow-xs">
                        <p class="text-[10px] font-bold text-sky-600 uppercase tracking-wider">👥 Pacientes / 📸 Fotos</p>
                        <p class="text-2xl font-extrabold text-sky-800 mt-1">${totalPacientesRed} <span class="text-xs font-bold text-slate-500">/ ${totalFotosRed}</span></p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-indigo-200 shadow-xs col-span-2">
                        <div class="flex justify-between items-center">
                            <p class="text-[10px] font-bold text-indigo-600 uppercase tracking-wider">⚡ Consumo IA Red (Tope ~$20/mes)</p>
                            <span class="text-xs font-extrabold text-indigo-900">~$${gastoEstimadoUSD} USD</span>
                        </div>
                        <div class="flex items-baseline justify-between mt-1">
                            <p class="text-lg font-extrabold text-slate-900">${creditosMesRed.toLocaleString()} <span class="text-xs font-semibold text-slate-400">/ ${topeGlobalIA.toLocaleString()} cr.</span></p>
                            <span class="text-[11px] font-bold text-indigo-700">${pctGlobalIA}%</span>
                        </div>
                        <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden mt-1.5">
                            <div class="${pctGlobalIA >= 85 ? 'bg-red-500' : 'bg-indigo-600'} h-full" style="width:${pctGlobalIA}%"></div>
                        </div>
                    </div>
                </div>

                ${bloqueAlertaCredenciales}
                ${bloqueSolicitudes}

                <!-- Muro de Anuncios Corporativos In-App + Tope Global -->
                <details class="bg-white rounded-2xl shadow-xs border border-slate-200 mb-6 overflow-hidden">
                    <summary class="px-6 py-4 cursor-pointer flex items-center justify-between text-sm font-extrabold text-slate-900 bg-slate-50/80 hover:bg-slate-100/70 transition">
                        <span>📢 Aviso Corporativo In-App (Promos y Cursos en Panel de Doctores) ${cfgGlobal.anuncio_activo ? '<span class="ml-2 text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">VISIBLE AHORA</span>' : '<span class="ml-2 text-[10px] bg-slate-200 text-slate-600 px-2 py-0.5 rounded-full">OCULTO</span>'}</span>
                        <span class="text-xs text-slate-400">Abrir / Editar ▾</span>
                    </summary>
                    <form action="/admin/clinicas/anuncio-global" method="POST" class="p-6 grid grid-cols-1 md:grid-cols-4 gap-4 border-t border-slate-100">
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Título del Aviso</label>
                            <input type="text" name="anuncio_titulo" value="${esc(cfgGlobal.anuncio_titulo || '')}" placeholder="Ej: Promo BioQuick FACE 10+2 esta semana" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Enlace / WhatsApp (Opcional)</label>
                            <input type="url" name="anuncio_url" value="${esc(cfgGlobal.anuncio_url || '')}" placeholder="https://..." class="w-full border border-slate-300 rounded-xl p-2.5 text-xs outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Cortacircuitos IA Red / Mes</label>
                            <input type="number" name="tope_global_ia_mes" min="1000" max="500000" value="${esc(topeGlobalIA)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs font-bold outline-none focus:border-forestaGold">
                        </div>
                        <div class="md:col-span-3">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Texto del Mensaje</label>
                            <input type="text" name="anuncio_texto" value="${esc(cfgGlobal.anuncio_texto || '')}" placeholder="Detalle breve de la promoción o invitación al congreso..." class="w-full border border-slate-300 rounded-xl p-2.5 text-xs outline-none focus:border-forestaGold">
                        </div>
                        <div class="flex items-end justify-between gap-3">
                            <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer pb-2">
                                <input type="checkbox" name="anuncio_activo" value="1" ${cfgGlobal.anuncio_activo ? 'checked' : ''} class="rounded border-slate-300">
                                <span>Mostrar banner</span>
                            </label>
                            <button type="submit" class="bg-forestaDark hover:bg-slate-800 text-forestaGold font-extrabold text-xs px-4 py-2.5 rounded-xl transition">💾 Guardar</button>
                        </div>
                    </form>
                </details>

                <!-- Formulario Activar Nueva Clínica -->
                <div id="bloqueFormCrear" class="bg-white rounded-2xl shadow-xs border ${crmOrigen ? 'border-amber-400 ring-2 ring-amber-200' : 'border-slate-200'} p-6 mb-6">
                    ${crmOrigen ? `
                    <div class="mb-4 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span class="font-extrabold text-amber-950">📇 Datos precargados desde CRM Doctores: ${esc(preResponsable)} (+${esc(preTelefono)}). Revisa el nombre comercial y pulsa Crear Cuenta.</span>
                        <a href="/admin/clinicas" class="text-amber-800 font-bold underline">Limpiar</a>
                    </div>` : ''}
                    <div class="mb-5 pb-3 border-b border-slate-100">
                        <h2 class="text-base font-extrabold text-slate-900">🏥 Activar Nueva Clínica / Doctor / Universidad</h2>
                        <p class="text-xs text-slate-500 mt-0.5">Al crear la cuenta se registra automáticamente en CRM Doctores con la etiqueta <strong>Aliado ERP</strong>.</p>
                    </div>

                    <form action="/admin/clinicas/crear" method="POST" enctype="multipart/form-data" id="formCrearClinica" class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <input type="hidden" name="solicitud_id" id="inputSolicitudId" value="">
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre de Clínica / Consultorio *</label>
                            <input type="text" name="nombre" id="inputNombreClinica" required value="${esc(preNombre)}" placeholder="Ej: Ortodoncia Dra. Pérez" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre del Doctor / Responsable *</label>
                            <input type="text" name="responsable" id="inputResponsable" required value="${esc(preResponsable)}" placeholder="Ej: Dra. María Pérez" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">WhatsApp del Consultorio *</label>
                            <input type="text" name="telefono_whatsapp" id="inputTelefonoClinica" required value="${esc(preTelefono)}" placeholder="Ej: 0991234567" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nivel Aliado Forestadent</label>
                            <select name="nivel_aliado" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm bg-white font-semibold outline-none focus:border-forestaGold">
                                <option value="regular">⭐ Aliado Regular (250 créditos IA · 60 fotos)</option>
                                <option value="top">👑 Cliente Top (500 créditos IA · 150 fotos)</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Cliente en QuickBooks (Radar 180d)</label>
                            <input type="text" name="cliente_quickbooks" list="listaClientesQB" placeholder="Escribe para buscar en QuickBooks..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Tipo / Ciudad</label>
                            <div class="grid grid-cols-2 gap-2">
                                <select name="tipo" class="border border-slate-300 rounded-xl p-2.5 text-xs bg-white outline-none">
                                    <option value="consultorio" ${preTipo === 'consultorio' ? 'selected' : ''}>Consultorio</option>
                                    <option value="clinica" ${preTipo === 'clinica' ? 'selected' : ''}>Clínica</option>
                                    <option value="universidad" ${preTipo === 'universidad' ? 'selected' : ''}>Universidad</option>
                                </select>
                                <input type="text" name="ciudad" value="${esc(preCiudad)}" class="border border-slate-300 rounded-xl p-2.5 text-xs outline-none">
                            </div>
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Servicios Principales (separados por coma)</label>
                            <input type="text" name="servicios" value="Ortodoncia convencional, Autoligado estético y metálico, Alineadores invisibles, Valoración inicial" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Usuario de Acceso (Opcional)</label>
                            <input type="text" name="usuario_acceso" placeholder="Automático si queda vacío" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📤 Subir Logo Inicial (Opcional)</label>
                            <input type="file" name="logo_file" accept="image/*" class="w-full border border-slate-300 rounded-xl p-2 text-xs bg-slate-50 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-forestaDark file:text-white cursor-pointer">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">O URL de Logo (Opcional)</label>
                            <input type="url" name="logo_url" placeholder="https://..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>
                        <div class="md:col-span-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100">
                            <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
                                <input type="checkbox" name="enviar_meta_api" value="1" checked class="rounded border-slate-300">
                                <span>Intentar envío automático por Meta WhatsApp API (además del botón manual)</span>
                            </label>
                            <button type="submit" class="bg-forestaDark hover:bg-slate-800 text-forestaGold font-extrabold text-xs uppercase tracking-wider px-6 py-3 rounded-xl shadow-sm transition">
                                ✨ Crear Cuenta y Generar Clave
                            </button>
                        </div>
                    </form>
                </div>

                <!-- Directorio con Radar QuickBooks 180 días -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <h2 class="text-sm font-extrabold text-slate-900 uppercase tracking-wide">Directorio de Aliados · Uso IA vs. Compras 180 Días</h2>
                        <div class="relative w-full md:w-72">
                            <span class="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">🔍</span>
                            <input type="text" id="buscarClinicas" value="${esc(buscarInicial)}" onkeyup="filtrarClinicas()" placeholder="Buscar clínica, doctor o QB..." class="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-medium outline-none focus:border-forestaGold">
                        </div>
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 text-[10px] font-extrabold text-slate-400 uppercase tracking-wider border-b border-slate-200">
                                    <th class="px-4 py-3">Clínica / Nivel</th>
                                    <th class="px-4 py-3">Créditos IA y Fotos</th>
                                    <th class="px-4 py-3">Compras QB (180d)</th>
                                    <th class="px-4 py-3 text-center">Estado</th>
                                    <th class="px-4 py-3 text-right">Control</th>
                                </tr>
                            </thead>
                            <tbody>${filasClinicas}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <!-- Modal Liviano de Gobernanza por Clínica -->
            <div id="modalGestion" class="hidden fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4">
                <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200">
                    <div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
                        <h3 id="modalTitulo" class="text-base font-extrabold text-slate-900">Gestionar Clínica</h3>
                        <button type="button" onclick="cerrarModalGestion()" class="text-slate-400 hover:text-slate-700 font-bold text-lg">✕</button>
                    </div>
                    <form id="formGestionClinica" method="POST" class="space-y-4 text-xs">
                        <div class="grid grid-cols-2 gap-3">
                            <div>
                                <label class="block font-bold text-slate-600 uppercase mb-1">Estado de Cuenta</label>
                                <select name="estado_cuenta" id="mEstado" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold bg-white">
                                    <option value="activo">🟢 Activo Total</option>
                                    <option value="solo_lectura">🟡 Solo Lectura (Sin IA / Sin citas)</option>
                                    <option value="bloqueado">🔴 Bloqueado (Cierre total)</option>
                                </select>
                            </div>
                            <div>
                                <label class="block font-bold text-slate-600 uppercase mb-1">Nivel Aliado</label>
                                <select name="nivel_aliado" id="mNivel" onchange="sincronizarDefaultsNivel()" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold bg-white">
                                    <option value="regular">⭐ Aliado Regular (250 / 60)</option>
                                    <option value="top">👑 Cliente Top (500 / 150)</option>
                                </select>
                            </div>
                        </div>
                        <div class="grid grid-cols-2 gap-3">
                            <div>
                                <label class="block font-bold text-slate-600 uppercase mb-1">Créditos IA / Mes</label>
                                <input type="number" name="creditos_ia_limite" id="mCreditos" min="0" max="5000" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold">
                            </div>
                            <div>
                                <label class="block font-bold text-slate-600 uppercase mb-1">Límite Fotos Activas</label>
                                <input type="number" name="limite_fotos" id="mFotos" min="0" max="2000" class="w-full border border-slate-300 rounded-xl p-2.5 font-bold">
                            </div>
                        </div>
                        <div>
                            <label class="block font-bold text-slate-600 uppercase mb-1">Cliente en QuickBooks (Radar 180 días)</label>
                            <input type="text" name="cliente_quickbooks" id="mQB" list="listaClientesQB" placeholder="Nombre exacto en QuickBooks..." class="w-full border border-slate-300 rounded-xl p-2.5">
                        </div>
                        <div>
                            <label class="block font-bold text-slate-600 uppercase mb-1">Nota Interna Admin (No visible al doctor)</label>
                            <input type="text" name="nota_admin" id="mNota" placeholder="Ej: Compra promedio $600/mes, plan promocional hotel..." class="w-full border border-slate-300 rounded-xl p-2.5">
                        </div>
                        <label class="flex items-center gap-2 font-bold text-slate-700 cursor-pointer pt-1">
                            <input type="checkbox" name="permitir_whatsapp_api" id="mWaApi" value="1" class="rounded border-slate-300">
                            <span>Habilitar conexión de WhatsApp API propio en su panel</span>
                        </label>
                        <div class="flex justify-end gap-2 pt-3 border-t border-slate-100">
                            <button type="button" onclick="cerrarModalGestion()" class="px-4 py-2 rounded-xl bg-slate-100 text-slate-600 font-bold">Cancelar</button>
                            <button type="submit" class="px-5 py-2 rounded-xl bg-forestaDark text-forestaGold font-extrabold">💾 Guardar Cambios</button>
                        </div>
                    </form>
                </div>
            </div>

            <script>
                function filtrarClinicas() {
                    const q = (document.getElementById('buscarClinicas').value || '').toLowerCase();
                    document.querySelectorAll('.fila-clinica').forEach(tr => {
                        tr.style.display = !q || (tr.getAttribute('data-busqueda') || '').includes(q) ? '' : 'none';
                    });
                }
                if (document.getElementById('buscarClinicas').value) {
                    filtrarClinicas();
                }
                ${crmOrigen ? "document.getElementById('bloqueFormCrear').scrollIntoView({ behavior: 'smooth' });" : ''}
                function cerrarModalGestion() {
                    document.getElementById('modalGestion').classList.add('hidden');
                }
                function sincronizarDefaultsNivel() {
                    const n = document.getElementById('mNivel').value;
                    document.getElementById('mCreditos').value = n === 'top' ? 500 : 250;
                    document.getElementById('mFotos').value = n === 'top' ? 150 : 60;
                }
                document.querySelectorAll('.btn-gestionar').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const d = btn.dataset;
                        document.getElementById('modalTitulo').textContent = 'Gestionar: ' + d.nombre;
                        document.getElementById('formGestionClinica').action = '/admin/clinicas/configurar/' + d.id;
                        document.getElementById('mEstado').value = d.estado;
                        document.getElementById('mNivel').value = d.nivel;
                        document.getElementById('mCreditos').value = d.creditos;
                        document.getElementById('mFotos').value = d.fotos;
                        document.getElementById('mQB').value = d.qb || '';
                        document.getElementById('mNota').value = d.nota || '';
                        document.getElementById('mWaApi').checked = d.waApi === '1';
                        document.getElementById('modalGestion').classList.remove('hidden');
                    });
                });
                document.querySelectorAll('.btn-cargar-solicitud').forEach(btn => {
                    btn.addEventListener('click', () => {
                        document.getElementById('inputSolicitudId').value = btn.dataset.id || '';
                        document.getElementById('inputResponsable').value = btn.dataset.nombre || '';
                        document.getElementById('inputNombreClinica').value = btn.dataset.nombre ? ('Consultorio ' + btn.dataset.nombre) : '';
                        document.getElementById('inputTelefonoClinica').value = btn.dataset.telefono || '';
                        document.getElementById('formCrearClinica').scrollIntoView({ behavior: 'smooth' });
                        document.getElementById('inputNombreClinica').focus();
                    });
                });
                function copiarMensajeCredenciales() {
                    const txt = document.getElementById('textoCredencialesCopiar');
                    if (txt) navigator.clipboard.writeText(txt.value).then(() => alert('✅ Mensaje copiado.'));
                }
            </script>
        </body>
        </html>`);
    } catch (error) {
        console.error('❌ Error cargando /admin/clinicas:', error);
        res.status(500).send('Error cargando módulo de Clínicas IA.');
    }
});

// ==========================================
// 2. CREAR NUEVA CLÍNICA + NIVEL + SILLÓN 1 + SYNC CRM DOCTORES
// ==========================================
router.post('/admin/clinicas/crear', manejarSubidaImagen('logo_file'), async (req, res) => {
    try {
        const nombre = (req.body.nombre || '').trim();
        const responsable = (req.body.responsable || '').trim();
        const telefono = normalizarTelefonoEC(req.body.telefono_whatsapp);
        const tipo = (req.body.tipo || 'consultorio').trim();
        const ciudad = (req.body.ciudad || 'Quito').trim();
        const servicios = (req.body.servicios || '').trim();
        const nivel = req.body.nivel_aliado === 'top' ? 'top' : 'regular';
        const defNivel = obtenerDefaultsNivel(nivel);
        const cliente_quickbooks = (req.body.cliente_quickbooks || '').trim();
        let logo_url = (req.body.logo_url || '').trim();
        let logo_public_id = '';
        let avisoLogo = '';
        const solicitudId = (req.body.solicitud_id || '').trim();
        const enviarMeta = req.body.enviar_meta_api === '1';

        if (!nombre || !telefono) {
            return res.send(`<script>alert('⚠️ Debes ingresar al menos el nombre y el WhatsApp.'); window.location.href='/admin/clinicas';</script>`);
        }

        if (req.errorSubida) {
            avisoLogo = `Logo no subido: ${req.errorSubida}`;
        } else if (req.file && req.file.buffer) {
            if (cloudinaryEstaConfigurado()) {
                try {
                    const subida = await subirImagenCloudinary(req.file.buffer, 'forestadent_logos');
                    logo_url = subida.url;
                    logo_public_id = subida.public_id;
                } catch (e) {
                    avisoLogo = 'Error subiendo logo a Cloudinary.';
                }
            } else {
                avisoLogo = 'Falta configurar CLOUDINARY_URL en Render para subir logos.';
            }
        }

        const slugBase = crearSlugLimpio(nombre);
        let slugFinal = slugBase;
        let contador = 2;
        while (await Clinica.exists({ slug: slugFinal })) slugFinal = `${slugBase}-${contador++}`;

        const userBase = crearSlugLimpio(req.body.usuario_acceso || slugFinal).replace(/-/g, '.');
        let usuarioFinal = userBase;
        let contUser = 2;
        while (await Clinica.exists({ usuario_acceso: usuarioFinal })) usuarioFinal = `${userBase}${contUser++}`;

        const passwordTemp = generarPasswordTemporal();
        const nuevaClinica = await new Clinica({
            slug: slugFinal,
            nombre,
            tipo,
            responsable,
            telefono_whatsapp: telefono,
            ciudad,
            servicios: servicios || 'Ortodoncia convencional, Autoligado, Alineadores, Valoración inicial',
            logo_url,
            logo_public_id,
            usuario_acceso: usuarioFinal,
            password_hash: hashPassword(passwordTemp),
            debe_cambiar_password: true,
            activo: true,
            estado_cuenta: 'activo',
            nivel_aliado: nivel,
            creditos_ia_limite: defNivel.creditos_ia,
            limite_fotos: defNivel.limite_fotos,
            cliente_quickbooks
        }).save();

        await asegurarDoctorPrincipal(nuevaClinica);
        await sincronizarClinicaEnCRM(nuevaClinica).catch(() => {});
        if (solicitudId) await Solicitud.findByIdAndUpdate(solicitudId, { estado_atencion: 'atendido' }).catch(() => {});

        const baseUrl = obtenerUrlBase(req);
        const urlPublica = `${baseUrl}/c/${slugFinal}`;
        const urlLogin = `${baseUrl}/mi-clinica/login`;
        const mensajeWhatsApp = armarMensajeCredenciales({
            nombre, responsable, urlPublica, urlLogin,
            usuario: usuarioFinal, passwordTemp,
            nivelNombre: defNivel.nombre, creditosLimite: defNivel.creditos_ia
        });

        let estadoEnvioMeta = 'Listo para enviar manualmente por WhatsApp.';
        if (enviarMeta) {
            const intento = await intentarEnviarWhatsAppMeta(telefono, mensajeWhatsApp);
            estadoEnvioMeta = intento.enviado
                ? '📨 Confirmación enviada por WhatsApp API.'
                : `ℹ️ Usa el botón verde de WhatsApp (${intento.motivo}).`;
        }

        req.session.ultimaCredencialCreada = {
            nombre, telefono, usuario: usuarioFinal, passwordTemp,
            urlPublica, urlLogin, mensajeWhatsApp, estadoEnvioMeta, avisoLogo
        };
        res.redirect('/admin/clinicas');
    } catch (error) {
        console.error('❌ Error creando clínica:', error);
        res.send(`<script>alert('❌ Error: ${esc(error.message)}'); window.location.href='/admin/clinicas';</script>`);
    }
});

// ==========================================
// 3. GUARDAR CONFIGURACIÓN DE GOBERNANZA POR CLÍNICA
// ==========================================
router.post('/admin/clinicas/configurar/:id', async (req, res) => {
    try {
        const estado = ['activo', 'solo_lectura', 'bloqueado'].includes(req.body.estado_cuenta)
            ? req.body.estado_cuenta : 'activo';
        const nivel = req.body.nivel_aliado === 'top' ? 'top' : 'regular';
        const defNivel = obtenerDefaultsNivel(nivel);
        const creditos = Math.max(0, Math.min(5000, Number(req.body.creditos_ia_limite || defNivel.creditos_ia)));
        const fotos = Math.max(0, Math.min(2000, Number(req.body.limite_fotos || defNivel.limite_fotos)));

        const actualizada = await Clinica.findByIdAndUpdate(req.params.id, {
            $set: {
                estado_cuenta: estado,
                activo: estado !== 'bloqueado',
                nivel_aliado: nivel,
                creditos_ia_limite: creditos,
                limite_fotos: fotos,
                cliente_quickbooks: String(req.body.cliente_quickbooks || '').trim(),
                nota_admin: String(req.body.nota_admin || '').trim(),
                'modulos_erp.whatsapp_api': req.body.permitir_whatsapp_api === '1'
            }
        }, { new: true }).lean();

        if (actualizada) await sincronizarClinicaEnCRM(actualizada).catch(() => {});
    } catch (e) {
        console.error('❌ Error configurando clínica:', e);
    }
    res.redirect('/admin/clinicas');
});

// ==========================================
// 4. CAMBIO RÁPIDO REGULAR (250) <-> TOP (500)
// ==========================================
router.post('/admin/clinicas/nivel/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id).select('nivel_aliado').lean();
        if (clinica) {
            const nuevoNivel = clinica.nivel_aliado === 'top' ? 'regular' : 'top';
            const def = obtenerDefaultsNivel(nuevoNivel);
            const actualizada = await Clinica.findByIdAndUpdate(
                req.params.id,
                { $set: { nivel_aliado: nuevoNivel, creditos_ia_limite: def.creditos_ia, limite_fotos: def.limite_fotos } },
                { new: true }
            ).lean();
            if (actualizada) await sincronizarClinicaEnCRM(actualizada).catch(() => {});
        }
    } catch (e) {
        console.error('❌ Error alternando nivel:', e);
    }
    res.redirect('/admin/clinicas');
});

// ==========================================
// 5. ANUNCIO GLOBAL IN-APP + CORTACIRCUITOS IA
// ==========================================
router.post('/admin/clinicas/anuncio-global', async (req, res) => {
    try {
        const tope = Math.max(1000, Math.min(500000, Number(req.body.tope_global_ia_mes || TOPE_GLOBAL_DEFAULT)));
        await ConfiguracionGlobal.findOneAndUpdate(
            { clave: 'global' },
            {
                $set: {
                    tope_global_ia_mes: tope,
                    anuncio_activo: req.body.anuncio_activo === '1',
                    anuncio_titulo: String(req.body.anuncio_titulo || '').trim().substring(0, 140),
                    anuncio_texto: String(req.body.anuncio_texto || '').trim().substring(0, 400),
                    anuncio_url: String(req.body.anuncio_url || '').trim(),
                    fecha_actualizacion: new Date()
                }
            },
            { upsert: true }
        );
        invalidarCacheConfigGlobal();
    } catch (e) {
        console.error('❌ Error guardando anuncio global:', e);
    }
    res.redirect('/admin/clinicas');
});

// ==========================================
// 6. COMPATIBILIDAD PAUSAR/ACTIVAR, RESET CLAVE Y ELIMINAR LIMPIO
// ==========================================
router.post('/admin/clinicas/estado/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id).select('activo estado_cuenta').lean();
        if (clinica) {
            const nuevoEstado = obtenerEstadoCuentaNormalizado(clinica) === 'activo' ? 'solo_lectura' : 'activo';
            await Clinica.updateOne({ _id: req.params.id }, { $set: { estado_cuenta: nuevoEstado, activo: nuevoEstado !== 'bloqueado' } });
        }
    } catch (e) {}
    res.redirect('/admin/clinicas');
});

router.post('/admin/clinicas/reset-clave/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id);
        if (!clinica) return res.redirect('/admin/clinicas');

        const passwordTemp = generarPasswordTemporal();
        clinica.password_hash = hashPassword(passwordTemp);
        clinica.debe_cambiar_password = true;
        await clinica.save();

        const defNivel = obtenerDefaultsNivel(clinica.nivel_aliado);
        const baseUrl = obtenerUrlBase(req);
        const urlPublica = `${baseUrl}/c/${clinica.slug}`;
        const urlLogin = `${baseUrl}/mi-clinica/login`;
        const mensajeWhatsApp = armarMensajeCredenciales({
            nombre: clinica.nombre, responsable: clinica.responsable, urlPublica, urlLogin,
            usuario: clinica.usuario_acceso, passwordTemp,
            nivelNombre: defNivel.nombre, creditosLimite: clinica.creditos_ia_limite || defNivel.creditos_ia
        });

        const intento = await intentarEnviarWhatsAppMeta(clinica.telefono_whatsapp, mensajeWhatsApp);
        req.session.ultimaCredencialCreada = {
            nombre: clinica.nombre, telefono: clinica.telefono_whatsapp,
            usuario: clinica.usuario_acceso, passwordTemp, urlPublica, urlLogin, mensajeWhatsApp,
            estadoEnvioMeta: intento.enviado ? '📨 Nueva clave enviada por WhatsApp API.' : '🔑 Nueva clave generada.'
        };
    } catch (e) {
        console.error('❌ Error reseteando clave:', e);
    }
    res.redirect('/admin/clinicas');
});

router.post('/admin/clinicas/descartar-solicitud/:id', async (req, res) => {
    await Solicitud.findByIdAndUpdate(req.params.id, { estado_atencion: 'atendido' }).catch(() => {});
    res.redirect('/admin/clinicas');
});

router.post('/admin/clinicas/eliminar/:id', async (req, res) => {
    try {
        const [clinica, historias, doctores] = await Promise.all([
            Clinica.findById(req.params.id).select('logo_public_id').lean(),
            HistoriaClinica.find({ clinica_id: req.params.id }).select('fotos.public_id').lean(),
            DoctorClinica.find({ clinica_id: req.params.id }).select('firma_public_id').lean()
        ]);

        const idsBorrar = [];
        if (clinica?.logo_public_id) idsBorrar.push(clinica.logo_public_id);
        for (const h of historias) {
            for (const f of (h.fotos || [])) if (f.public_id) idsBorrar.push(f.public_id);
        }
        for (const d of doctores) if (d.firma_public_id) idsBorrar.push(d.firma_public_id);

        if (idsBorrar.length > 0 && cloudinaryEstaConfigurado()) {
            await Promise.all(idsBorrar.map(pid => eliminarImagenCloudinary(pid).catch(() => {})));
        }

        await Promise.all([
            PacienteClinica.deleteMany({ clinica_id: req.params.id }),
            DoctorClinica.deleteMany({ clinica_id: req.params.id }),
            CitaClinica.deleteMany({ clinica_id: req.params.id }),
            BloqueoAgenda.deleteMany({ clinica_id: req.params.id }),
            HistoriaClinica.deleteMany({ clinica_id: req.params.id }),
            PlanPagoPaciente.deleteMany({ clinica_id: req.params.id }),
            CotizacionClinica.deleteMany({ clinica_id: req.params.id }),
            ConsentimientoClinica.deleteMany({ clinica_id: req.params.id }),
            Clinica.findByIdAndDelete(req.params.id)
        ]);
    } catch (e) {
        console.error('❌ Error eliminando clínica:', e);
    }
    res.redirect('/admin/clinicas');
});

// ==========================================
// 7. ENTRAR COMO SOPORTE EN 1 CLIC
// ==========================================
router.post('/admin/clinicas/soporte/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id).select('_id').lean();
        if (!clinica) return res.redirect('/admin/clinicas');
        req.session.clinicaId = String(clinica._id);
        req.session.clinicaRol = 'admin';
        req.session.doctorId = null;
        req.session.modoSoporteClinica = true;
        return res.redirect('/mi-clinica/panel');
    } catch (e) {
        return res.redirect('/admin/clinicas');
    }
});

module.exports = router;
