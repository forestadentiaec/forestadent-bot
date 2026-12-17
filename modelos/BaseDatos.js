const mongoose = require('mongoose');
const crypto = require('crypto');

// ==========================================
// HELPERS DE SEGURIDAD (NATIVO NODE.JS)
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

function generarTokenPortal() {
    return crypto.randomBytes(18).toString('hex');
}

// 1. CRM DE CLIENTES Y FICHAS PROFESIONALES (FORESTADENT B2B)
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
    tipo_solicitud: String,
    contenido_texto: String,
    estado_atencion: { type: String, default: 'pendiente' },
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

// 6. CONFIGURACIÓN GLOBAL (CORTACIRCUITOS $20 + MURO DE ANUNCIOS IN-APP)
const configuracionGlobalSchema = new mongoose.Schema({
    clave: { type: String, required: true, unique: true, default: 'global' },
    tope_global_ia_mes: { type: Number, default: 85000 },
    anuncio_activo: { type: Boolean, default: false },
    anuncio_titulo: { type: String, default: '' },
    anuncio_texto: { type: String, default: '' },
    anuncio_url: { type: String, default: '' },
    fecha_actualizacion: { type: Date, default: Date.now }
});
const ConfiguracionGlobal = mongoose.model('ConfiguracionGlobal', configuracionGlobalSchema);

// 7. MULTI-TENANT: DOCTORES, CLÍNICAS Y UNIVERSIDADES ALIADAS + GOBERNANZA
const clinicaSchema = new mongoose.Schema({
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    nombre: { type: String, required: true, trim: true },
    tipo: { type: String, default: 'consultorio' },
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
    nivel_aliado: { type: String, enum: ['regular', 'top'], default: 'regular' },
    estado_cuenta: { type: String, enum: ['activo', 'solo_lectura', 'bloqueado'], default: 'activo' },
    creditos_ia_limite: { type: Number, default: 250 },
    creditos_ia_usados: { type: Number, default: 0 },
    periodo_ia_ym: { type: String, default: '' },
    limite_fotos: { type: Number, default: 60 },
    cliente_quickbooks: { type: String, default: '', trim: true },
    nota_admin: { type: String, default: '' },
    modulos_erp: {
        historia_clinica: { type: Boolean, default: true },
        finanzas: { type: Boolean, default: true },
        portal_paciente: { type: Boolean, default: true },
        whatsapp_api: { type: Boolean, default: false }
    },
    whatsapp_api_activo: { type: Boolean, default: false },
    whatsapp_api_phone_id: { type: String, default: '' },
    whatsapp_api_token: { type: String, default: '' },
    gemini_api_key_propia: { type: String, default: '' },
    fecha_creacion: { type: Date, default: Date.now }
});
clinicaSchema.index({ periodo_ia_ym: 1, estado_cuenta: 1 });
const Clinica = mongoose.model('Clinica', clinicaSchema);

// 8. MULTI-TENANT: DOCTORES / SILLONES + FIRMA PRECARGADA
const doctorClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    nombre: { type: String, required: true, trim: true },
    especialidad: { type: String, default: 'Ortodoncia' },
    registro_profesional: { type: String, default: '' },
    sillon: { type: String, default: 'Sillón 1' },
    telefono_whatsapp: { type: String, default: '' },
    firma_url: { type: String, default: '' },
    firma_public_id: { type: String, default: '' },
    porcentaje_comision: { type: Number, default: 0 },
    usuario_acceso: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password_hash: { type: String, required: true },
    debe_cambiar_password: { type: Boolean, default: true },
    activo: { type: Boolean, default: true },
    es_principal: { type: Boolean, default: false },
    dias_laborales: { type: [Number], default: [1, 2, 3, 4, 5] },
    hora_inicio: { type: String, default: '09:00' },
    hora_fin: { type: String, default: '18:00' },
    almuerzo_inicio: { type: String, default: '13:00' },
    almuerzo_fin: { type: String, default: '14:00' },
    duracion_cita_min: { type: Number, default: 45 },
    fecha_creacion: { type: Date, default: Date.now }
});
doctorClinicaSchema.index({ clinica_id: 1, activo: 1 });
const DoctorClinica = mongoose.model('DoctorClinica', doctorClinicaSchema);

// 9. MULTI-TENANT: PACIENTES (FILIACIÓN LEGAL COMPLETA + PORTAL)
const mensajeChatSchema = new mongoose.Schema({
    rol: { type: String, enum: ['usuario', 'asistente'], required: true },
    texto: { type: String, required: true },
    fecha: { type: Date, default: Date.now }
}, { _id: false });

const pacienteClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    clinica_slug: { type: String, required: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', default: null },
    numero_paciente: { type: Number, default: 0 },
    nombre: { type: String, required: true, trim: true },
    telefono: { type: String, required: true, trim: true },
    cedula: { type: String, default: '', trim: true },
    sexo: { type: String, default: '', trim: true },
    ocupacion: { type: String, default: '', trim: true },
    contacto_emergencia: { type: String, default: '', trim: true },
    nombre_representante: { type: String, default: '', trim: true },
    fecha_nacimiento: { type: String, default: '' },
    token_portal: { type: String, default: generarTokenPortal, index: true },
    portal_intentos_fallidos: { type: Number, default: 0 },
    portal_bloqueado_hasta: { type: Date, default: null },
    canal: { type: String, default: 'web_ia' },
    motivo: { type: String, default: '' },
    resumen_ia: { type: String, default: '' },
    estado: { type: String, default: 'nuevo' },
    notas: { type: String, default: '' },
    mensajes: { type: [mensajeChatSchema], default: [] },
    ultima_interaccion: { type: Date, default: Date.now },
    fecha: { type: Date, default: Date.now }
});
pacienteClinicaSchema.index({ clinica_id: 1, telefono: 1 });
pacienteClinicaSchema.index({ clinica_id: 1, numero_paciente: -1 });
pacienteClinicaSchema.index({ clinica_id: 1, ultima_interaccion: -1 });
const PacienteClinica = mongoose.model('PacienteClinica', pacienteClinicaSchema);

// 10. MULTI-TENANT: CITAS AGENDADAS POR SILLÓN
const citaClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', required: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', default: null },
    paciente_nombre: { type: String, required: true, trim: true },
    paciente_telefono: { type: String, required: true, trim: true },
    fecha: { type: String, required: true },
    hora_inicio: { type: String, required: true },
    hora_fin: { type: String, required: true },
    motivo: { type: String, default: 'Valoración inicial' },
    estado: { type: String, default: 'pendiente_confirmacion' },
    origen: { type: String, default: 'web_ia' },
    notas: { type: String, default: '' },
    fecha_creacion: { type: Date, default: Date.now }
});
citaClinicaSchema.index({ clinica_id: 1, fecha: 1, estado: 1 });
citaClinicaSchema.index({ clinica_id: 1, doctor_id: 1, fecha: 1 });
const CitaClinica = mongoose.model('CitaClinica', citaClinicaSchema);

// 11. MULTI-TENANT: BLOQUEOS MANUALES DE AGENDA
const bloqueoAgendaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', required: true },
    fecha: { type: String, required: true },
    todo_el_dia: { type: Boolean, default: true },
    hora_inicio: { type: String, default: '00:00' },
    hora_fin: { type: String, default: '23:59' },
    motivo: { type: String, default: 'Horario bloqueado' },
    fecha_creacion: { type: Date, default: Date.now }
});
bloqueoAgendaSchema.index({ clinica_id: 1, doctor_id: 1, fecha: 1 });
const BloqueoAgenda = mongoose.model('BloqueoAgenda', bloqueoAgendaSchema);

// 12. ERP: HISTORIA CLÍNICA DE ORTODONCIA COMPLETA (10 MÓDULOS + 2 FOTOS + EVOLUCIONES)
const evolucionClinicaSchema = new mongoose.Schema({
    fecha: { type: Date, default: Date.now },
    doctor_nombre: { type: String, default: '' },
    arco_superior: { type: String, default: '' },
    arco_inferior: { type: String, default: '' },
    mecanica_aplicada: { type: String, default: '' },
    higiene: { type: String, default: 'Buena' },
    cooperacion: { type: String, default: 'Buena' },
    brackets_despegados: { type: String, default: '' },
    procedimiento: { type: String, required: true },
    indicaciones_paciente: { type: String, default: '' },
    proxima_cita_sugerida: { type: String, default: '' }
});

const fotoClinicaSchema = new mongoose.Schema({
    tipo: { type: String, enum: ['inicio', 'final'], required: true },
    url: { type: String, required: true },
    public_id: { type: String, default: '' },
    etiqueta: { type: String, default: '' },
    visible_paciente: { type: Boolean, default: true },
    fecha: { type: Date, default: Date.now }
});

const historiaClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', required: true, unique: true },

    // Campos base (compatibilidad 100% con expedientes previos)
    alergias: { type: String, default: 'Ninguna conocida' },
    antecedentes_medicos: { type: String, default: '' },
    medicacion_actual: { type: String, default: '' },
    maloclusion: { type: String, default: 'Clase I' },
    sistema_brackets: { type: String, default: 'Autoligado Metálico (BioQuick)' },
    prescripcion_slot: { type: String, default: '.022 FACE' },
    fecha_inicio_tratamiento: { type: String, default: '' },
    duracion_estimada_meses: { type: Number, default: 18 },
    estado_tratamiento: { type: String, enum: ['valoracion', 'activo', 'retencion', 'finalizado'], default: 'activo' },
    fecha_alta_tratamiento: { type: Date, default: null },
    fecha_borrado_fotos_programado: { type: Date, default: null },
    enlace_drive_externo: { type: String, default: '' },
    diagnostico_plan: { type: String, default: '' },
    odontograma_notas: { type: mongoose.Schema.Types.Mixed, default: {} },

    // Módulo 1: Motivo textual y antecedentes odontológicos
    motivo_antecedentes: {
        motivo_textual: { type: String, default: '' },
        ortodoncia_previa: { type: String, default: 'No' },
        detalle_ortodoncia_previa: { type: String, default: '' },
        traumatismo_dental: { type: String, default: 'No' },
        detalle_traumatismo: { type: String, default: '' },
        extracciones_previas: { type: String, default: '' },
        frecuencia_cepillado: { type: String, default: '3 veces/día' },
        ultima_profilaxis: { type: String, default: '' }
    },

    // Módulo 2: Alertas médicas estructuradas (Semáforo)
    alertas_sistemicas: {
        alergia_latex: { type: Boolean, default: false },
        alergia_niquel: { type: Boolean, default: false },
        alergia_anestesicos: { type: Boolean, default: false },
        diabetes: { type: Boolean, default: false },
        coagulacion: { type: Boolean, default: false },
        cardiopatia: { type: Boolean, default: false },
        asma_rinitis: { type: Boolean, default: false },
        epilepsia: { type: Boolean, default: false },
        osteoporosis: { type: Boolean, default: false },
        embarazo: { type: Boolean, default: false },
        bifosfonatos: { type: Boolean, default: false },
        corticoides: { type: Boolean, default: false },
        anticoagulantes: { type: Boolean, default: false },
        estiron_puberal: { type: String, default: 'No aplica / Adulto' }
    },

    // Módulo 3: Examen Extraoral y Estética Facial
    examen_extraoral: {
        biotipo_facial: { type: String, default: 'Mesofacial' },
        simetria_facial: { type: String, default: 'Simétrico' },
        tercio_inferior: { type: String, default: 'Normal' },
        sellado_labial: { type: String, default: 'Competente' },
        perfil_facial: { type: String, default: 'Recto' },
        angulo_nasolabial: { type: String, default: 'Normal (90°-110°)' },
        linea_e_labio_sup: { type: String, default: 'Normal' },
        linea_e_labio_inf: { type: String, default: 'Normal' },
        exposicion_gingival: { type: String, default: 'Normal' },
        arco_sonrisa: { type: String, default: 'Consonante' },
        corredores_bucales: { type: String, default: 'Normales' },
        linea_media_facial: { type: String, default: 'Coincidente' }
    },

    // Módulo 4: Análisis Funcional, Hábitos y ATM (RC-MIC)
    examen_funcional_atm: {
        respiracion: { type: String, default: 'Nasal' },
        deglucion: { type: String, default: 'Normal' },
        habitos: { type: String, default: 'Ninguno referido' },
        bruxismo: { type: String, default: 'No' },
        atm_ruidos: { type: String, default: 'Sin ruidos' },
        atm_dolor: { type: String, default: 'Sin dolor' },
        apertura_maxima_mm: { type: String, default: '' },
        patron_apertura: { type: String, default: 'Recto' },
        discrepancia_rc_mic: { type: String, default: 'No' },
        detalle_rc_mic: { type: String, default: '' }
    },

    // Módulo 5: Examen Intraoral y Periodontal
    examen_intraoral: {
        tipo_denticion: { type: String, default: 'Permanente' },
        higiene_oral: { type: String, default: 'Buena' },
        biotipo_gingival: { type: String, default: 'Grueso' },
        inflamacion_sangrado: { type: String, default: 'Ausente' },
        recesiones_gingivales: { type: String, default: 'Ninguna' },
        tejidos_blandos_frenillos: { type: String, default: 'Sin hallazgos patológicos' },
        amigdalas: { type: String, default: 'Normales' }
    },

    // Módulo 6: Análisis Oclusal (3 Planos) y Espacio / Bolton
    analisis_oclusal: {
        molar_der: { type: String, default: 'Clase I' },
        molar_izq: { type: String, default: 'Clase I' },
        canina_der: { type: String, default: 'Clase I' },
        canina_izq: { type: String, default: 'Clase I' },
        overjet_mm: { type: String, default: '' },
        overbite_mm: { type: String, default: '' },
        mordida_vertical: { type: String, default: 'Normal' },
        curva_spee: { type: String, default: 'Plana / Normal' },
        mordida_cruzada: { type: String, default: 'Ausente' },
        linea_media_sup: { type: String, default: 'Centrada' },
        linea_media_inf: { type: String, default: 'Centrada' },
        discrepancia_sup_mm: { type: String, default: '' },
        discrepancia_inf_mm: { type: String, default: '' },
        bolton_anterior: { type: String, default: 'Normal' },
        bolton_total: { type: String, default: 'Normal' }
    },

    // Módulo 7: Estudios Imagenológicos y Cefalometría
    estudios_cefalometria: {
        fecha_panoramica: { type: String, default: '' },
        estado_radicular: { type: String, default: 'Normal' },
        crestas_oseas: { type: String, default: 'Normales' },
        terceros_molares: { type: String, default: '' },
        hallazgos_panoramica: { type: String, default: '' },
        sna: { type: String, default: '' },
        snb: { type: String, default: '' },
        anb: { type: String, default: '' },
        wits: { type: String, default: '' },
        fma: { type: String, default: '' },
        eje_facial: { type: String, default: '' },
        u1_sn: { type: String, default: '' },
        impa: { type: String, default: '' },
        interincisivo: { type: String, default: '' },
        cvm_estadio: { type: String, default: 'No evaluado' },
        estudios_adjuntos: { type: String, default: '' }
    },

    // Módulo 8: Diagnóstico Integral y Plan Biomecánico
    diagnostico_integral: {
        esqueletal: { type: String, default: '' },
        dental: { type: String, default: '' },
        funcional: { type: String, default: '' },
        periodontal_estetico: { type: String, default: '' },
        manejo_espacio: { type: String, default: 'Sin extracciones' },
        piezas_extraccion: { type: String, default: '' },
        tipo_anclaje: { type: String, default: 'Moderado' },
        auxiliares: { type: String, default: '' },
        interconsultas: { type: String, default: '' },
        pronostico: { type: String, default: 'Favorable' },
        plan_retencion_previsto: { type: String, default: '' }
    },

    // Módulo 9: Hoja de Cementado (Bonding)
    cementado: {
        fecha_sup: { type: String, default: '' },
        fecha_inf: { type: String, default: '' },
        adhesivo_resina: { type: String, default: '' },
        altura_brackets: { type: String, default: 'Estándar FACE / MBT' },
        tubos_bandas: { type: String, default: '' }
    },

    // Módulo 10: Alta y Controles de Retención
    retencion_alta: {
        rx_final_paralelismo: { type: String, default: 'Pendiente' },
        objetivos_cumplidos: { type: String, default: '' },
        retenedor_sup: { type: String, default: '' },
        retenedor_inf: { type: String, default: '' },
        fecha_entrega_retenedores: { type: String, default: '' },
        control_1m: { type: String, default: '' },
        control_3m: { type: String, default: '' },
        control_6m: { type: String, default: '' },
        control_12m: { type: String, default: '' }
    },

    fotos: { type: [fotoClinicaSchema], default: [] },
    evoluciones: { type: [evolucionClinicaSchema], default: [] },
    fecha_actualizacion: { type: Date, default: Date.now }
});
historiaClinicaSchema.index({ clinica_id: 1, estado_tratamiento: 1 });
historiaClinicaSchema.index({ fecha_borrado_fotos_programado: 1 });
const HistoriaClinica = mongoose.model('HistoriaClinica', historiaClinicaSchema);

// 13. ERP: PLANES DE PAGO, CUOTAS Y ABONOS
const abonoPacienteSchema = new mongoose.Schema({
    fecha: { type: Date, default: Date.now },
    monto: { type: Number, required: true },
    metodo: { type: String, default: 'Efectivo' },
    referencia: { type: String, default: '' },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', default: null },
    registrado_por: { type: String, default: '' }
});

const planPagoPacienteSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', required: true, unique: true },
    concepto: { type: String, default: 'Tratamiento Integral de Ortodoncia' },
    valor_total: { type: Number, default: 0 },
    entrada_inicial: { type: Number, default: 0 },
    numero_cuotas: { type: Number, default: 12 },
    valor_cuota_mensual: { type: Number, default: 0 },
    dia_pago_mensual: { type: Number, default: 5 },
    abonos: { type: [abonoPacienteSchema], default: [] },
    fecha_creacion: { type: Date, default: Date.now }
});
planPagoPacienteSchema.index({ clinica_id: 1 });
const PlanPagoPaciente = mongoose.model('PlanPagoPaciente', planPagoPacienteSchema);

// 14. ERP: COTIZACIONES FIRMADAS Y CONSENTIMIENTOS DIGITALES
const cotizacionClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', required: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', default: null },
    codigo_documento: { type: String, required: true },
    titulo: { type: String, default: 'Presupuesto de Ortodoncia' },
    opciones: [{
        nombre: String,
        sistema: String,
        duracion_meses: Number,
        incluye: String,
        valor_total: Number,
        entrada_inicial: Number,
        numero_cuotas: Number,
        valor_cuota: Number
    }],
    opcion_aprobada_idx: { type: Number, default: null },
    vigencia_dias: { type: Number, default: 15 },
    estado: { type: String, enum: ['borrador', 'enviada', 'aprobada', 'rechazada'], default: 'enviada' },
    firma_paciente_data: { type: String, default: '' },
    fecha_aprobacion: { type: Date, default: null },
    fecha_creacion: { type: Date, default: Date.now }
});
cotizacionClinicaSchema.index({ clinica_id: 1, paciente_id: 1, fecha_creacion: -1 });
const CotizacionClinica = mongoose.model('CotizacionClinica', cotizacionClinicaSchema);

const consentimientoClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    paciente_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PacienteClinica', required: true },
    doctor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorClinica', default: null },
    tipo: { type: String, enum: ['consentimiento_ortodoncia', 'acta_alta_retenedores'], default: 'consentimiento_ortodoncia' },
    codigo_documento: { type: String, required: true },
    firmante_nombre: { type: String, required: true },
    firmante_cedula: { type: String, default: '' },
    firma_paciente_data: { type: String, required: true },
    fecha_firma: { type: Date, default: Date.now }
});
consentimientoClinicaSchema.index({ clinica_id: 1, paciente_id: 1 });
const ConsentimientoClinica = mongoose.model('ConsentimientoClinica', consentimientoClinicaSchema);

// 15. BI & LOGÍSTICA: HISTORIAL DE VENTAS QUICKBOOKS
const ventaHistoricaSchema = new mongoose.Schema({
    hash_unico: { type: String, required: true, unique: true },
    seccion: { type: String, default: 'Inventory' },
    categoria: { type: String, default: 'General' },
    etiqueta_item: { type: String, default: '' },
    sku: { type: String, default: '', index: true },
    tipo: { type: String, default: 'Invoice' },
    fecha: { type: Date, required: true },
    fecha_raw: { type: String, default: '' },
    anio: { type: Number, index: true },
    mes: { type: Number },
    ym: { type: String, index: true },
    quarter: { type: String },
    semester: { type: String },
    num_doc: { type: String, default: '' },
    memo: { type: String, default: '' },
    cliente: { type: String, default: '' },
    qty: { type: Number, default: 0 },
    um: { type: String, default: '' },
    precio_unitario: { type: Number, default: 0 },
    monto: { type: Number, default: 0 },
    es_retencion_impuesto: { type: Boolean, default: false },
    fecha_importacion: { type: Date, default: Date.now }
});
ventaHistoricaSchema.index({ es_retencion_impuesto: 1, fecha: -1, cliente: 1 });
const VentaHistorica = mongoose.model('VentaHistorica', ventaHistoricaSchema);

// HELPER: ASIGNAR NÚMERO DE PACIENTE CORRELATIVO POR CLÍNICA (101, 102...)
async function obtenerSiguienteNumeroPaciente(clinicaId) {
    const ultimo = await PacienteClinica.findOne({ clinica_id: clinicaId })
        .sort({ numero_paciente: -1 })
        .select('numero_paciente')
        .lean();
    return Math.max(100, Number(ultimo?.numero_paciente || 100)) + 1;
}

module.exports = {
    Usuario,
    Solicitud,
    Producto,
    Campana,
    Ticket,
    ConfiguracionGlobal,
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    BloqueoAgenda,
    HistoriaClinica,
    PlanPagoPaciente,
    CotizacionClinica,
    ConsentimientoClinica,
    VentaHistorica,
    inicializarCatalogo,
    hashPassword,
    verificarPassword,
    generarPasswordTemporal,
    generarTokenPortal,
    obtenerSiguienteNumeroPaciente
};
