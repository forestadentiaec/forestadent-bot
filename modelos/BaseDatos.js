const mongoose = require('mongoose');
const crypto = require('crypto');

// ==========================================
// HELPERS DE SEGURIDAD PARA CONTRASEÑAS (NATIVO NODE.JS)
// ==========================================
function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

function verificarPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, key] = storedHash.split(':');
    const derived = crypto.scryptSync(String(password), salt, 64);
    const keyBuf = Buffer.from(key, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
}

function generarPasswordTemporal() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let pass = 'FD-';
    for (let i = 0; i < 6; i++) {
        pass += chars.charAt(crypto.randomInt(0, chars.length));
    }
    return pass;
}

// 1. CRM DE CLIENTES Y FICHAS PROFESIONALES
const usuarioSchema = new mongoose.Schema({
    telefono: String,
    nombre_whatsapp: String,
    ciudad: { type: String, default: 'Quito' },
    direccion: { type: String, default: '' },
    especialidad: { type: String, default: 'Ortodoncia' },
    institucion: { type: String, default: '' },
    cumpleanos: { type: String, default: '' },
    estado_conversacion: { type: String, default: 'inicio' },
    tipo_establecimiento: { type: String, default: 'consultorio' },
    etiquetas: { type: String, default: '' },
    notas: { type: String, default: '' },
    ultima_campana: { type: String, default: '' },
    ultima_interaccion: { type: Date, default: Date.now },
    fecha_registro: { type: Date, default: Date.now }
});
const Usuario = mongoose.model('Usuario', usuarioSchema);

// 2. GESTIÓN DE PEDIDOS Y COTIZACIONES
const solicitudSchema = new mongoose.Schema({
    telefono_cliente: String,
    nombre_cliente: String,
    tipo_solicitud: String, // 'pedido', 'cotizacion', 'validacion_pago', 'contacto'
    contenido_texto: String,
    estado_atencion: { type: String, default: 'pendiente' }, // 'pendiente', 'despachado', 'pago_aprobado'
    id_campana_relacionada: { type: String, default: null },
    fecha: { type: Date, default: Date.now }
});
const Solicitud = mongoose.model('Solicitud', solicitudSchema);

// 3. CATÁLOGO DE PRODUCTOS E INTELIGENCIA DE INVENTARIO
const productoSchema = new mongoose.Schema({
    codigo: String,
    nombre: String,
    categoria: String,
    precio: Number,
    empaque: String,
    descripcion: { type: String, default: '' },
    imagen_url: { type: String, default: '' },
    imagen_public_id: { type: String, default: '' },
    stock_actual: { type: Number, default: 0 },
    stock_seguridad: { type: Number, default: 10 },
    lead_time_dias: { type: Number, default: 30 }
});
const Producto = mongoose.model('Producto', productoSchema);

const productosIniciales = [
    { codigo: "202-3743", nombre: "Arco acero recto superior .017x.025", categoria: "Arcos", precio: 1.00, empaque: "Paquete de 10 unidades", stock_actual: 50, stock_seguridad: 15, lead_time_dias: 30 },
    { codigo: "202-3843", nombre: "Arco acero recto inferior .017x.025", categoria: "Arcos", precio: 1.00, empaque: "Paquete de 10 unidades", stock_actual: 12, stock_seguridad: 15, lead_time_dias: 30 }
];

async function inicializarCatalogo() {
    try {
        const conteo = await Producto.countDocuments();
        if (conteo === 0) await Producto.insertMany(productosIniciales);
    } catch (error) { console.error("Error inicializando catálogo:", error); }
}

// 4. HISTORIAL DE CAMPAÑAS, CURSOS Y RECORDATORIOS
const campanaSchema = new mongoose.Schema({
    nombre_campana: String,
    mensaje_cuerpo: String,
    enlace_pdf: String,
    datos_bancarios: String,
    fecha_evento: { type: Date, default: null },
    recordatorio_enviado: { type: Boolean, default: false },
    fecha_envio: { type: Date, default: Date.now },
    metricas_enviados: { type: Number, default: 0 },
    metricas_info: { type: Number, default: 0 },
    metricas_reservas: { type: Number, default: 0 },
    metricas_pagos: { type: Number, default: 0 }
});
const Campana = mongoose.model('Campana', campanaSchema);

// 5. TICKETS DE ACCESO (CÓDIGOS QR Y DIPLOMAS)
const ticketSchema = new mongoose.Schema({
    id_unico: String,
    telefono_cliente: String,
    nombre_cliente: String,
    nombre_evento: String,
    asistencia_confirmada: { type: Boolean, default: false },
    fecha_emision: { type: Date, default: Date.now },
    fecha_escaneo: { type: Date, default: null }
});
const Ticket = mongoose.model('Ticket', ticketSchema);

// 6. MULTI-TENANT: DOCTORES, CLÍNICAS Y UNIVERSIDADES ALIADAS
const clinicaSchema = new mongoose.Schema({
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    nombre: { type: String, required: true, trim: true },
    tipo: { type: String, default: 'consultorio' }, // 'consultorio', 'clinica', 'universidad'
    responsable: { type: String, default: '' },
    telefono_whatsapp: { type: String, default: '' },
    ciudad: { type: String, default: 'Quito' },
    direccion: { type: String, default: '' },
    horarios: { type: String, default: 'Lunes a Viernes 09:00 - 18:00' },
    logo_url: { type: String, default: '' },
    logo_public_id: { type: String, default: '' },
    color_primario: { type: String, default: '#0b1f38' },
    color_acento: { type: String, default: '#cda434' },
    servicios: { type: String, default: 'Ortodoncia convencional, Autoligado estético y metálico, Alineadores invisibles, Valoración inicial' },
    mensaje_bienvenida: { type: String, default: '¡Hola! Soy el asistente virtual del consultorio. Déjame tus datos para ayudarte con información de tratamientos y agendar tu valoración.' },
    instrucciones_ia: { type: String, default: '' },
    usuario_acceso: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password_hash: { type: String, required: true },
    debe_cambiar_password: { type: Boolean, default: true },
    activo: { type: Boolean, default: true },
    whatsapp_api_phone_id: { type: String, default: '' },
    whatsapp_api_token: { type: String, default: '' },
    fecha_creacion: { type: Date, default: Date.now }
});
const Clinica = mongoose.model('Clinica', clinicaSchema);

// 7. MULTI-TENANT: DOCTORES / SILLONES DENTRO DE CADA CLÍNICA
const doctorClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true, index: true },
    nombre: { type: String, required: true, trim: true },
    especialidad: { type: String, default: 'Ortodoncia' },
    sillon: { type: String, default: 'Sillón 1' },
    telefono_whatsapp: { type: String, default: '' },
    usuario_acceso: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password_hash: { type: String, required: true },
    debe_cambiar_password: { type: Boolean, default: true },
    activo: { type: Boolean, default: true },
    es_principal: { type: Boolean, default: false },
    // Configuración de Agenda por Doctor / Sillón (Hora Ecuador UTC-5)
    dias_laborales: { type: [Number], default: [1, 2, 3, 4, 5] }, // 0=Dom, 1=Lun ... 6=Sáb
    hora_inicio: { type: String, default: '09:00' },
    hora_fin: { type: String, default: '18:00' },
    almuerzo_inicio: { type: String, default: '13:00' },
    almuerzo_fin: { type: String, default: '14:00' },
    duracion_cita_min: { type: Number, default: 45 },
    fecha_creacion: { type: Date, default: Date.now }
});
const DoctorClinica = mongoose.model('DoctorClinica', doctorClinicaSchema);

// 8. MULTI-TENANT: PACIENTES CAPTURADOS POR CADA CLÍNICA (CON HISTORIAL DE CHAT)
const mensajeChatSchema = new mongoose.Schema({
    rol: { type: String, enum: ['usuario', 'asistente'], required: true },
    texto: { type: String, required: true },
    fecha: { type: Date, default: Date.now }
}, { _id: false });

const pacienteClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true, index: true },
    clinica_slug: { type: String, required: true, index: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', default: null, index: true },
    nombre: { type: String, required: true, trim: true },
    telefono: { type: String, required: true, trim: true, index: true },
    canal: { type: String, default: 'web_ia' }, // 'web_ia', 'whatsapp_api', 'manual'
    motivo: { type: String, default: '' },
    resumen_ia: { type: String, default: '' },
    estado: { type: String, default: 'nuevo' }, // 'nuevo', 'contactado', 'agendado', 'descartado'
    notas: { type: String, default: '' },
    mensajes: { type: [mensajeChatSchema], default: [] },
    ultima_interaccion: { type: Date, default: Date.now },
    fecha: { type: Date, default: Date.now }
});
const PacienteClinica = mongoose.model('PacienteClinica', pacienteClinicaSchema);

// 9. MULTI-TENANT: CITAS AGENDADAS POR SILLÓN (ESTADO INICIAL PENDIENTE DE CONFIRMACIÓN)
const citaClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true, index: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', required: true, index: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', default: null },
    paciente_nombre: { type: String, required: true, trim: true },
    paciente_telefono: { type: String, required: true, trim: true },
    fecha: { type: String, required: true, index: true }, // 'YYYY-MM-DD' hora Ecuador
    hora_inicio: { type: String, required: true }, // 'HH:MM'
    hora_fin: { type: String, required: true }, // 'HH:MM'
    motivo: { type: String, default: 'Valoración inicial' },
    estado: { type: String, default: 'pendiente_confirmacion', index: true }, // 'pendiente_confirmacion', 'confirmada', 'atendida', 'cancelada'
    origen: { type: String, default: 'web_ia' }, // 'web_ia', 'whatsapp_api', 'manual'
    notas: { type: String, default: '' },
    fecha_creacion: { type: Date, default: Date.now }
});
const CitaClinica = mongoose.model('CitaClinica', citaClinicaSchema);

// 10. MULTI-TENANT: BLOQUEOS MANUALES DE AGENDA POR DOCTOR / SILLÓN
const bloqueoAgendaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true, index: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', required: true, index: true },
    fecha: { type: String, required: true, index: true }, // 'YYYY-MM-DD'
    todo_el_dia: { type: Boolean, default: true },
    hora_inicio: { type: String, default: '00:00' },
    hora_fin: { type: String, default: '23:59' },
    motivo: { type: String, default: 'Horario bloqueado' },
    fecha_creacion: { type: Date, default: Date.now }
});
const BloqueoAgenda = mongoose.model('BloqueoAgenda', bloqueoAgendaSchema);

// 11. BI & LOGÍSTICA: HISTORIAL DE VENTAS IMPORTADAS DESDE QUICKBOOKS
const ventaHistoricaSchema = new mongoose.Schema({
    hash_unico: { type: String, required: true, unique: true, index: true },
    seccion: { type: String, default: 'Inventory' },
    categoria: { type: String, default: 'General' },
    etiqueta_item: { type: String, default: '' },
    sku: { type: String, default: '', index: true },
    tipo: { type: String, default: 'Invoice' },
    fecha: { type: Date, required: true, index: true },
    fecha_raw: { type: String, default: '' },
    anio: { type: Number, index: true },
    mes: { type: Number },
    ym: { type: String, index: true },
    quarter: { type: String },
    semester: { type: String },
    num_doc: { type: String, default: '' },
    memo: { type: String, default: '' },
    cliente: { type: String, default: '', index: true },
    qty: { type: Number, default: 0 },
    um: { type: String, default: '' },
    precio_unitario: { type: Number, default: 0 },
    monto: { type: Number, default: 0 },
    es_retencion_impuesto: { type: Boolean, default: false, index: true },
    fecha_importacion: { type: Date, default: Date.now }
});
const VentaHistorica = mongoose.model('VentaHistorica', ventaHistoricaSchema);

module.exports = {
    Usuario,
    Solicitud,
    Producto,
    Campana,
    Ticket,
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    BloqueoAgenda,
    VentaHistorica,
    inicializarCatalogo,
    hashPassword,
    verificarPassword,
    generarPasswordTemporal
};