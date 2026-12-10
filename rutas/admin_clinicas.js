const express = require('express');
const router = express.Router();
const {
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    BloqueoAgenda,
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
        if (res.ok && !data.error) {
            return { enviado: true, motivo: 'Enviado por Meta WhatsApp API.' };
        }
        return { enviado: false, motivo: data.error?.message || 'Restricción de ventana 24h de Meta API (usa el botón manual de WhatsApp).' };
    } catch (e) {
        return { enviado: false, motivo: 'Error de red enviando por API (usa el botón manual de WhatsApp).' };
    }
}

function armarMensajeCredenciales({ nombre, responsable, urlPublica, urlLogin, usuario, passwordTemp }) {
    return `¡Hola ${responsable || nombre}! 🎉\n\nBienvenido al *Ecosistema IA para Clientes Aliados de Forestadent Ecuador*.\n\nYa activamos tu cuenta para *${nombre}*:\n\n🌐 *Tu Página Pública con Asistente IA y Agenda:*\n${urlPublica}\n\n🔐 *Tu Panel Privado (Agenda Multi-Sillón, Pacientes, QR y Logo):*\n${urlLogin}\n\n👤 *Usuario Admin:* ${usuario}\n🔑 *Contraseña temporal:* ${passwordTemp}\n\n⚠️ Por seguridad, al ingresar por primera vez el sistema te pedirá crear tu contraseña definitiva. Luego podrás configurar tus horarios, agregar otros doctores/sillones y subir tu logo.\n\n¡Éxitos con tu nuevo asistente inteligente!`;
}

// ==========================================
// 1. PANEL PRINCIPAL DE CLÍNICAS / INQUILINOS
// ==========================================
router.get('/admin/clinicas', async (req, res) => {
    try {
        const [clinicas, solicitudesPendientes, conteosPacientes, conteosDoctores] = await Promise.all([
            Clinica.find().sort({ fecha_creacion: -1 }).lean(),
            Solicitud.find({
                contenido_texto: /SOLICITUD PANEL IA/i,
                estado_atencion: { $ne: 'atendido' }
            }).sort({ fecha: -1 }).limit(20).lean(),
            PacienteClinica.aggregate([
                { $group: { _id: '$clinica_id', total: { $sum: 1 } } }
            ]),
            DoctorClinica.aggregate([
                { $group: { _id: '$clinica_id', total: { $sum: 1 } } }
            ])
        ]);

        const mapaPacientes = {};
        let totalPacientesRed = 0;
        conteosPacientes.forEach(item => {
            mapaPacientes[String(item._id)] = item.total;
            totalPacientesRed += item.total;
        });

        const mapaDoctores = {};
        conteosDoctores.forEach(item => {
            mapaDoctores[String(item._id)] = item.total;
        });

        const baseUrl = obtenerUrlBase(req);
        const cloudActivo = cloudinaryEstaConfigurado();
        const alertaCredenciales = req.session.ultimaCredencialCreada || null;
        delete req.session.ultimaCredencialCreada;

        const activasCount = clinicas.filter(c => c.activo).length;

        const bloqueAlertaCredenciales = alertaCredenciales ? `
        <div class="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-6 mb-6 shadow-md">
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
                <div>
                    <h3 class="text-base font-extrabold text-emerald-950">✅ Cuenta lista: ${esc(alertaCredenciales.nombre)}</h3>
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
        </div>
        ` : '';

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
                        <button
                            type="button"
                            class="btn-cargar-solicitud flex-1 bg-forestaGold hover:bg-amber-600 text-forestaDark hover:text-white text-xs font-extrabold py-2 px-3 rounded-xl transition"
                            data-id="${esc(s._id)}"
                            data-nombre="${esc(s.nombre_cliente || '')}"
                            data-telefono="${esc(s.telefono_cliente || '')}"
                        >
                            ⚡ Cargar para Aprobar
                        </button>
                        <form action="/admin/clinicas/descartar-solicitud/${esc(s._id)}" method="POST">
                            <button type="submit" class="bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold py-2 px-3 rounded-xl transition">Ocultar</button>
                        </form>
                    </div>
                </div>
                `).join('')}
            </div>
        </div>
        ` : '';

        const filasClinicas = clinicas.length > 0 ? clinicas.map(c => {
            const totalPac = mapaPacientes[String(c._id)] || 0;
            const totalDocs = mapaDoctores[String(c._id)] || 1;
            const urlPub = `${baseUrl}/c/${c.slug}`;
            const badgeEstado = c.activo
                ? '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">Activa</span>'
                : '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 uppercase">Pausada</span>';
            const badgeClave = c.debe_cambiar_password
                ? '<span class="text-[10px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">Pendiente 1er ingreso</span>'
                : '<span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">Clave actualizada</span>';
            const avatarLogo = c.logo_url
                ? `<img src="${esc(c.logo_url)}" alt="Logo" class="w-10 h-10 rounded-xl object-contain bg-white border border-slate-200 p-0.5 flex-shrink-0">`
                : `<div class="w-10 h-10 rounded-xl bg-forestaDark text-forestaGold font-extrabold text-sm flex items-center justify-center flex-shrink-0">${esc((c.nombre || 'C').charAt(0).toUpperCase())}</div>`;

            const filtroTexto = `${c.nombre || ''} ${c.responsable || ''} ${c.usuario_acceso || ''} ${c.ciudad || ''}`.toLowerCase();

            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-clinica" data-busqueda="${esc(filtroTexto)}">
                <td class="px-4 py-4">
                    <div class="flex items-start gap-3">
                        ${avatarLogo}
                        <div>
                            <div class="font-bold text-sm text-slate-900">${esc(c.nombre)}</div>
                            <div class="text-xs text-slate-500">${esc(c.responsable || '')} · <span class="uppercase font-semibold">${esc(c.tipo)}</span> · ${esc(c.ciudad)}</div>
                            <div class="mt-1 flex items-center gap-2 flex-wrap">
                                <span class="text-[11px] font-mono text-slate-500">User: <strong class="text-slate-800">${esc(c.usuario_acceso)}</strong></span>
                                <span class="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">🦷 ${totalDocs} sillón(es)</span>
                                ${badgeClave}
                            </div>
                        </div>
                    </div>
                </td>
                <td class="px-4 py-4 text-xs">
                    <div class="font-mono text-slate-700 mb-1">${esc(c.telefono_whatsapp || 'Sin WhatsApp')}</div>
                    <a href="${esc(urlPub)}" target="_blank" class="text-sky-700 hover:underline font-semibold break-all">/c/${esc(c.slug)} ↗</a>
                </td>
                <td class="px-4 py-4 text-center">
                    <span class="inline-block bg-sky-50 text-sky-800 border border-sky-200 font-extrabold text-xs px-3 py-1 rounded-xl">${totalPac}</span>
                </td>
                <td class="px-4 py-4 text-center whitespace-nowrap">${badgeEstado}</td>
                <td class="px-4 py-4">
                    <div class="flex flex-wrap gap-1.5 justify-end">
                        <form action="/admin/clinicas/estado/${esc(c._id)}" method="POST">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${c.activo ? 'bg-amber-100 text-amber-800 hover:bg-amber-200' : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'} transition">
                                ${c.activo ? '⏸ Pausar' : '▶ Activar'}
                            </button>
                        </form>
                        <form action="/admin/clinicas/reset-clave/${esc(c._id)}" method="POST" onsubmit="return confirm('¿Generar una nueva contraseña temporal para ${esc(c.nombre)}?');">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-forestaDark text-white hover:bg-slate-800 transition">
                                🔑 Clave
                            </button>
                        </form>
                        <form action="/admin/clinicas/eliminar/${esc(c._id)}" method="POST" onsubmit="return confirm('¿Eliminar definitivamente ${esc(c.nombre)}, sus doctores, citas y pacientes registrados?');">
                            <button type="submit" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 transition">
                                🗑
                            </button>
                        </form>
                    </div>
                </td>
            </tr>
            `;
        }).join('') : `
            <tr>
                <td colspan="5" class="p-10 text-center text-sm text-slate-400">
                    Todavía no has creado ninguna clínica, consultorio o universidad aliada. Crea la primera arriba para probarla.
                </td>
            </tr>
        `;

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Clínicas IA Multi-Tenant | Forestadent Ecuador</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}

            <div class="max-w-7xl mx-auto">
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Ecosistema Multi-Tenant</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Clínicas, Doctores & Universidades IA</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Activa cuentas aliadas con página pública, agenda multi-sillón, asistente IA y panel privado.</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        ${cloudActivo
                            ? '<span class="text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-3 py-1.5 rounded-full">☁️ Cloudinary Activo</span>'
                            : '<span class="text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 px-3 py-1.5 rounded-full">⏳ Cloudinary pendiente</span>'}
                        <a href="/mi-clinica/login" target="_blank" class="bg-forestaDark hover:bg-slate-800 text-forestaGold text-xs font-bold px-4 py-2 rounded-xl shadow-xs transition">🔐 Login de Doctores ↗</a>
                    </div>
                </div>

                <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                    <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Cuentas Creadas</p>
                        <p class="text-2xl font-extrabold text-slate-900 mt-1">${clinicas.length}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs">
                        <p class="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">🟢 Aliadas Activas</p>
                        <p class="text-2xl font-extrabold text-emerald-700 mt-1">${activasCount}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-sky-200 shadow-xs">
                        <p class="text-[10px] font-bold text-sky-600 uppercase tracking-wider">👥 Pacientes IA Red</p>
                        <p class="text-2xl font-extrabold text-sky-800 mt-1">${totalPacientesRed}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-amber-200 shadow-xs">
                        <p class="text-[10px] font-bold text-amber-600 uppercase tracking-wider">🚀 Solicitudes Web</p>
                        <p class="text-2xl font-extrabold text-amber-700 mt-1">${solicitudesPendientes.length}</p>
                    </div>
                </div>

                ${bloqueAlertaCredenciales}
                ${bloqueSolicitudes}

                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 p-6 mb-6">
                    <div class="mb-5 pb-3 border-b border-slate-100">
                        <h2 class="text-base font-extrabold text-slate-900">🏥 Activar Nueva Clínica / Doctor / Universidad</h2>
                        <p class="text-xs text-slate-500 mt-0.5">Crea automáticamente la cuenta administradora, el primer sillón/agenda, la web con IA y la clave temporal.</p>
                    </div>

                    <form action="/admin/clinicas/crear" method="POST" enctype="multipart/form-data" id="formCrearClinica" class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <input type="hidden" name="solicitud_id" id="inputSolicitudId" value="">

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre de Clínica / Consultorio *</label>
                            <input type="text" name="nombre" id="inputNombreClinica" required placeholder="Ej: Ortodoncia Dra. Pérez" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre del Doctor / Responsable *</label>
                            <input type="text" name="responsable" id="inputResponsable" required placeholder="Ej: Dra. María Pérez" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">WhatsApp del Consultorio *</label>
                            <input type="text" name="telefono_whatsapp" id="inputTelefonoClinica" required placeholder="Ej: 0991234567" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Tipo de Establecimiento</label>
                            <select name="tipo" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm bg-white outline-none focus:border-forestaGold">
                                <option value="consultorio">Consultorio Particular</option>
                                <option value="clinica">Clínica Odontológica</option>
                                <option value="universidad">Universidad / Posgrado</option>
                            </select>
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Ciudad</label>
                            <input type="text" name="ciudad" value="Quito" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Usuario de Acceso (Opcional)</label>
                            <input type="text" name="usuario_acceso" placeholder="Se genera automático si queda vacío" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div class="md:col-span-3">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Servicios Principales (separados por coma)</label>
                            <input type="text" name="servicios" value="Ortodoncia convencional, Autoligado estético y metálico, Alineadores invisibles, Valoración inicial" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📤 Subir Logo Inicial (Opcional — el doctor también puede subirlo en su panel)</label>
                            <input type="file" name="logo_file" accept="image/*" class="w-full border border-slate-300 rounded-xl p-2 text-xs bg-slate-50 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-forestaDark file:text-white cursor-pointer">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">O URL de Logo (Opcional)</label>
                            <input type="url" name="logo_url" placeholder="https://..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm outline-none focus:border-forestaGold">
                        </div>

                        <div class="md:col-span-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100">
                            <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
                                <input type="checkbox" name="enviar_meta_api" value="1" checked class="rounded border-slate-300">
                                <span>Intentar envío automático de credenciales por Meta WhatsApp API (además del botón manual)</span>
                            </label>
                            <button type="submit" class="bg-forestaDark hover:bg-slate-800 text-forestaGold font-extrabold text-xs uppercase tracking-wider px-6 py-3 rounded-xl shadow-sm transition">
                                ✨ Crear Cuenta y Generar Clave Temporal
                            </button>
                        </div>
                    </form>
                </div>

                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <h2 class="text-sm font-extrabold text-slate-900 uppercase tracking-wide">Directorio de Clientes Aliados con IA</h2>
                        <div class="relative w-full md:w-72">
                            <span class="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">🔍</span>
                            <input type="text" id="buscarClinicas" onkeyup="filtrarClinicas()" placeholder="Buscar clínica, doctor o usuario..." class="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-medium outline-none focus:border-forestaGold">
                        </div>
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 text-[10px] font-extrabold text-slate-400 uppercase tracking-wider border-b border-slate-200">
                                    <th class="px-4 py-3">Clínica / Usuario</th>
                                    <th class="px-4 py-3">WhatsApp y Enlace Público</th>
                                    <th class="px-4 py-3 text-center">Pacientes IA</th>
                                    <th class="px-4 py-3 text-center">Estado</th>
                                    <th class="px-4 py-3 text-right">Acciones</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${filasClinicas}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                function filtrarClinicas() {
                    const q = (document.getElementById('buscarClinicas').value || '').toLowerCase();
                    document.querySelectorAll('.fila-clinica').forEach(tr => {
                        const txt = tr.getAttribute('data-busqueda') || '';
                        tr.style.display = !q || txt.includes(q) ? '' : 'none';
                    });
                }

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
                    if (!txt) return;
                    navigator.clipboard.writeText(txt.value).then(() => {
                        alert('✅ Mensaje con credenciales copiado. Ya puedes pegarlo en WhatsApp o correo.');
                    });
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
// 2. CREAR NUEVA CLÍNICA + SILLÓN 1 + CLAVE TEMPORAL
// ==========================================
router.post('/admin/clinicas/crear', manejarSubidaImagen('logo_file'), async (req, res) => {
    try {
        const nombre = (req.body.nombre || '').trim();
        const responsable = (req.body.responsable || '').trim();
        const telefono = normalizarTelefonoEC(req.body.telefono_whatsapp);
        const tipo = (req.body.tipo || 'consultorio').trim();
        const ciudad = (req.body.ciudad || 'Quito').trim();
        const servicios = (req.body.servicios || '').trim();
        let logo_url = (req.body.logo_url || '').trim();
        let logo_public_id = '';
        let avisoLogo = '';
        const solicitudId = (req.body.solicitud_id || '').trim();
        const enviarMeta = req.body.enviar_meta_api === '1';

        if (!nombre || !telefono) {
            return res.send(`<script>alert('⚠️ Debes ingresar al menos el nombre y el WhatsApp.'); window.location.href='/admin/clinicas';</script>`);
        }

        if (req.errorSubida) {
            avisoLogo = `La clínica se creó, pero el logo no se subió: ${req.errorSubida}`;
        } else if (req.file && req.file.buffer) {
            if (cloudinaryEstaConfigurado()) {
                try {
                    const subida = await subirImagenCloudinary(req.file.buffer, 'forestadent_logos');
                    logo_url = subida.url;
                    logo_public_id = subida.public_id;
                } catch (e) {
                    avisoLogo = 'La clínica se creó, pero hubo un error subiendo el logo a Cloudinary. El doctor puede subirlo desde su panel.';
                }
            } else {
                avisoLogo = 'La clínica se creó, pero aún falta configurar CLOUDINARY_URL en Render para guardar archivos de logo.';
            }
        }

        const slugBase = crearSlugLimpio(nombre);
        let slugFinal = slugBase;
        let contador = 2;
        while (await Clinica.findOne({ slug: slugFinal })) {
            slugFinal = `${slugBase}-${contador++}`;
        }

        const userBase = crearSlugLimpio(req.body.usuario_acceso || slugFinal).replace(/-/g, '.');
        let usuarioFinal = userBase;
        let contUser = 2;
        while (await Clinica.findOne({ usuario_acceso: usuarioFinal })) {
            usuarioFinal = `${userBase}${contUser++}`;
        }

        const passwordTemp = generarPasswordTemporal();
        const password_hash = hashPassword(passwordTemp);

        const nuevaClinica = new Clinica({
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
            password_hash,
            debe_cambiar_password: true,
            activo: true
        });
        await nuevaClinica.save();

        // Crear automáticamente su primer sillón / agenda
        await asegurarDoctorPrincipal(nuevaClinica);

        if (solicitudId) {
            await Solicitud.findByIdAndUpdate(solicitudId, { estado_atencion: 'atendido' }).catch(() => {});
        }

        const baseUrl = obtenerUrlBase(req);
        const urlPublica = `${baseUrl}/c/${slugFinal}`;
        const urlLogin = `${baseUrl}/mi-clinica/login`;

        const mensajeWhatsApp = armarMensajeCredenciales({
            nombre,
            responsable,
            urlPublica,
            urlLogin,
            usuario: usuarioFinal,
            passwordTemp
        });

        let estadoEnvioMeta = 'Listo para enviar manualmente por WhatsApp.';
        if (enviarMeta) {
            const intento = await intentarEnviarWhatsAppMeta(telefono, mensajeWhatsApp);
            estadoEnvioMeta = intento.enviado
                ? '📨 Confirmación enviada automáticamente por WhatsApp API.'
                : `ℹ️ API Meta no envió (${intento.motivo}). Usa el botón verde de WhatsApp aquí al lado.`;
        }

        req.session.ultimaCredencialCreada = {
            nombre,
            telefono,
            usuario: usuarioFinal,
            passwordTemp,
            urlPublica,
            urlLogin,
            mensajeWhatsApp,
            estadoEnvioMeta,
            avisoLogo
        };

        res.redirect('/admin/clinicas');
    } catch (error) {
        console.error('❌ Error creando clínica:', error);
        res.send(`<script>alert('❌ Error creando clínica: ${esc(error.message)}'); window.location.href='/admin/clinicas';</script>`);
    }
});

// ==========================================
// 3. PAUSAR / REACTIVAR CLÍNICA
// ==========================================
router.post('/admin/clinicas/estado/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id);
        if (clinica) {
            clinica.activo = !clinica.activo;
            await clinica.save();
        }
        res.redirect('/admin/clinicas');
    } catch (error) {
        console.error('❌ Error cambiando estado de clínica:', error);
        res.redirect('/admin/clinicas');
    }
});

// ==========================================
// 4. GENERAR NUEVA CLAVE TEMPORAL
// ==========================================
router.post('/admin/clinicas/reset-clave/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id);
        if (!clinica) return res.redirect('/admin/clinicas');

        const passwordTemp = generarPasswordTemporal();
        clinica.password_hash = hashPassword(passwordTemp);
        clinica.debe_cambiar_password = true;
        await clinica.save();

        const baseUrl = obtenerUrlBase(req);
        const urlPublica = `${baseUrl}/c/${clinica.slug}`;
        const urlLogin = `${baseUrl}/mi-clinica/login`;

        const mensajeWhatsApp = armarMensajeCredenciales({
            nombre: clinica.nombre,
            responsable: clinica.responsable,
            urlPublica,
            urlLogin,
            usuario: clinica.usuario_acceso,
            passwordTemp
        });

        const intento = await intentarEnviarWhatsAppMeta(clinica.telefono_whatsapp, mensajeWhatsApp);

        req.session.ultimaCredencialCreada = {
            nombre: clinica.nombre,
            telefono: clinica.telefono_whatsapp,
            usuario: clinica.usuario_acceso,
            passwordTemp,
            urlPublica,
            urlLogin,
            mensajeWhatsApp,
            estadoEnvioMeta: intento.enviado
                ? '📨 Nueva clave temporal enviada por WhatsApp API.'
                : `🔑 Nueva clave temporal generada. Usa el botón de WhatsApp para enviarla.`
        };

        res.redirect('/admin/clinicas');
    } catch (error) {
        console.error('❌ Error reseteando clave:', error);
        res.redirect('/admin/clinicas');
    }
});

// ==========================================
// 5. DESCARTAR SOLICITUD PENDIENTE / ELIMINAR CLÍNICA
// ==========================================
router.post('/admin/clinicas/descartar-solicitud/:id', async (req, res) => {
    try {
        await Solicitud.findByIdAndUpdate(req.params.id, { estado_atencion: 'atendido' });
    } catch (e) {}
    res.redirect('/admin/clinicas');
});

router.post('/admin/clinicas/eliminar/:id', async (req, res) => {
    try {
        const clinica = await Clinica.findById(req.params.id);
        if (clinica && clinica.logo_public_id) {
            await eliminarImagenCloudinary(clinica.logo_public_id);
        }
        await Promise.all([
            PacienteClinica.deleteMany({ clinica_id: req.params.id }),
            DoctorClinica.deleteMany({ clinica_id: req.params.id }),
            CitaClinica.deleteMany({ clinica_id: req.params.id }),
            BloqueoAgenda.deleteMany({ clinica_id: req.params.id }),
            Clinica.findByIdAndDelete(req.params.id)
        ]);
    } catch (e) {
        console.error('❌ Error eliminando clínica:', e);
    }
    res.redirect('/admin/clinicas');
});

module.exports = router;