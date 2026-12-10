const {
    DoctorClinica,
    CitaClinica,
    BloqueoAgenda,
    PacienteClinica
} = require('../modelos/BaseDatos');

const MODELOS_GEMINI_ACTUALIZADOS = [
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-flash-latest'
];

const DIAS_CORTO = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

// ==========================================
// 1. UTILIDADES DE FECHA Y HORA ECUADOR (UTC-5)
// ==========================================
function obtenerAhoraEcuador() {
    const ahora = new Date();
    const ecMs = ahora.getTime() - (5 * 60 * 60 * 1000);
    const ec = new Date(ecMs);
    const anio = ec.getUTCFullYear();
    const mes = String(ec.getUTCMonth() + 1).padStart(2, '0');
    const dia = String(ec.getUTCDate()).padStart(2, '0');
    const hh = ec.getUTCHours();
    const mm = ec.getUTCMinutes();
    return {
        fechaStr: `${anio}-${mes}-${dia}`,
        horaStr: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
        horaMinutos: (hh * 60) + mm,
        diaSemana: ec.getUTCDay()
    };
}

function sumarDiasFecha(fechaStr, dias) {
    const [y, m, d] = String(fechaStr).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + Number(dias || 0), 12, 0, 0));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

function diaSemanaDeFecha(fechaStr) {
    const [y, m, d] = String(fechaStr).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return dt.getUTCDay();
}

function formatearFechaBonita(fechaStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fechaStr || ''))) return String(fechaStr || '');
    const [y, m, d] = fechaStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return `${DIAS_CORTO[dt.getUTCDay()]} ${String(d).padStart(2, '0')} ${MESES_CORTO[m - 1]}`;
}

function aMinutos(hhmm) {
    const match = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return (h * 60) + m;
}

function deMinutos(totalMin) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function haySolapamiento(iniA, finA, iniB, finB) {
    return iniA < finB && finA > iniB;
}

function crearUsuarioLimpio(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, '.')
        .replace(/^\.+|\.+$/g, '')
        .substring(0, 35) || 'doctor';
}

// ==========================================
// 2. ASEGURAR PRIMER DOCTOR / SILLÓN POR CLÍNICA
// ==========================================
async function asegurarDoctorPrincipal(clinica) {
    const existentes = await DoctorClinica.find({ clinica_id: clinica._id }).sort({ es_principal: -1, fecha_creacion: 1 });
    if (existentes.length > 0) return existentes;

    const baseUser = crearUsuarioLimpio(`dr.${clinica.usuario_acceso || clinica.slug}`);
    let usuarioFinal = baseUser;
    let cont = 2;
    while (await DoctorClinica.findOne({ usuario_acceso: usuarioFinal })) {
        usuarioFinal = `${baseUser}${cont++}`;
    }

    const docPrincipal = await new DoctorClinica({
        clinica_id: clinica._id,
        nombre: clinica.responsable || clinica.nombre,
        especialidad: 'Ortodoncia',
        sillon: 'Sillón 1',
        telefono_whatsapp: clinica.telefono_whatsapp || '',
        usuario_acceso: usuarioFinal,
        password_hash: clinica.password_hash,
        debe_cambiar_password: false,
        activo: true,
        es_principal: true,
        dias_laborales: [1, 2, 3, 4, 5],
        hora_inicio: '09:00',
        hora_fin: '18:00',
        almuerzo_inicio: '13:00',
        almuerzo_fin: '14:00',
        duracion_cita_min: 45
    }).save();

    return [docPrincipal];
}

// ==========================================
// 3. CÁLCULO DE CUPOS LIBRES POR DOCTOR Y DÍA
// ==========================================
function obtenerCuposLibresDoctor(doctor, fechaStr, citasDelDia, bloqueosDelDia) {
    if (!doctor || !doctor.activo) return [];

    const diaSem = diaSemanaDeFecha(fechaStr);
    const diasLab = Array.isArray(doctor.dias_laborales) ? doctor.dias_laborales.map(Number) : [1, 2, 3, 4, 5];
    if (!diasLab.includes(diaSem)) return [];

    if (bloqueosDelDia.some(b => b.todo_el_dia)) return [];

    const iniJornada = aMinutos(doctor.hora_inicio) ?? (9 * 60);
    const finJornada = aMinutos(doctor.hora_fin) ?? (18 * 60);
    const duracion = Math.max(15, Math.min(180, Number(doctor.duracion_cita_min) || 45));

    const almIni = aMinutos(doctor.almuerzo_inicio);
    const almFin = aMinutos(doctor.almuerzo_fin);

    const ahoraEC = obtenerAhoraEcuador();
    const esHoy = fechaStr === ahoraEC.fechaStr;

    const cupos = [];
    let cursor = iniJornada;

    while (cursor + duracion <= finJornada) {
        const slotIni = cursor;
        const slotFin = cursor + duracion;

        // Si el turno toca la franja de almuerzo, saltar limpio al fin del almuerzo (ej. 14:00)
        if (almIni !== null && almFin !== null && almFin > almIni) {
            if (haySolapamiento(slotIni, slotFin, almIni, almFin)) {
                cursor = Math.max(almFin, cursor + 1);
                continue;
            }
        }

        // Margen mínimo de 30 minutos si es hoy
        if (esHoy && slotIni <= ahoraEC.horaMinutos + 30) {
            cursor += duracion;
            continue;
        }

        // Excluir bloqueos parciales
        const chocaBloqueo = bloqueosDelDia.some(b => {
            const bIni = aMinutos(b.hora_inicio);
            const bFin = aMinutos(b.hora_fin);
            return bIni !== null && bFin !== null && haySolapamiento(slotIni, slotFin, bIni, bFin);
        });
        if (chocaBloqueo) {
            cursor += duracion;
            continue;
        }

        // Excluir citas ya ocupadas
        const chocaCita = citasDelDia.some(c => {
            if (c.estado === 'cancelada') return false;
            const cIni = aMinutos(c.hora_inicio);
            const cFin = aMinutos(c.hora_fin);
            return cIni !== null && cFin !== null && haySolapamiento(slotIni, slotFin, cIni, cFin);
        });
        if (chocaCita) {
            cursor += duracion;
            continue;
        }

        cupos.push({
            hora_inicio: deMinutos(slotIni),
            hora_fin: deMinutos(slotFin)
        });
        cursor += duracion;
    }

    return cupos;
}

// ==========================================
// 4. DISPONIBILIDAD CONSOLIDADA MULTI-SILLÓN (PRÓXIMOS N DÍAS)
// ==========================================
async function obtenerDisponibilidadClinica(clinica, diasAdelante = 7, doctorIdFiltro = null) {
    const todosDoctores = await asegurarDoctorPrincipal(clinica);
    let doctoresActivos = todosDoctores.filter(d => d.activo);
    if (doctorIdFiltro) {
        doctoresActivos = doctoresActivos.filter(d => String(d._id) === String(doctorIdFiltro));
    }

    const ahoraEC = obtenerAhoraEcuador();
    const fechas = [];
    for (let i = 0; i < diasAdelante; i++) {
        fechas.push(sumarDiasFecha(ahoraEC.fechaStr, i));
    }

    const [citas, bloqueos] = await Promise.all([
        CitaClinica.find({
            clinica_id: clinica._id,
            fecha: { $in: fechas },
            estado: { $ne: 'cancelada' }
        }).lean(),
        BloqueoAgenda.find({
            clinica_id: clinica._id,
            fecha: { $in: fechas }
        }).lean()
    ]);

    const dias = fechas.map(fechaStr => {
        const doctoresDia = doctoresActivos.map(doc => {
            const docId = String(doc._id);
            const citasDocDia = citas.filter(c => String(c.doctor_id) === docId && c.fecha === fechaStr);
            const bloqDocDia = bloqueos.filter(b => String(b.doctor_id) === docId && b.fecha === fechaStr);
            const cupos = obtenerCuposLibresDoctor(doc, fechaStr, citasDocDia, bloqDocDia);
            return {
                doctor_id: docId,
                nombre: doc.nombre,
                especialidad: doc.especialidad || 'Ortodoncia',
                sillon: doc.sillon || 'Sillón 1',
                duracion_cita_min: doc.duracion_cita_min || 45,
                cupos
            };
        }).filter(d => d.cupos.length > 0);

        return {
            fecha: fechaStr,
            etiqueta: formatearFechaBonita(fechaStr),
            doctores: doctoresDia
        };
    }).filter(d => d.doctores.length > 0);

    return {
        hoy_ec: ahoraEC.fechaStr,
        doctores: doctoresActivos.map(d => ({
            id: String(d._id),
            nombre: d.nombre,
            especialidad: d.especialidad || 'Ortodoncia',
            sillon: d.sillon || 'Sillón 1',
            duracion_cita_min: d.duracion_cita_min || 45
        })),
        dias
    };
}

// ==========================================
// 5. AGENDAR CITA CON BLOQUEO REAL
// ==========================================
async function agendarCitaPendiente({
    clinica,
    doctorId,
    pacienteId = null,
    pacienteNombre,
    pacienteTelefono,
    fecha,
    horaInicio,
    motivo = 'Valoración inicial',
    origen = 'web_ia'
}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) {
        return { ok: false, error: 'Fecha inválida (usa formato YYYY-MM-DD).' };
    }
    const minInicio = aMinutos(horaInicio);
    if (minInicio === null) {
        return { ok: false, error: 'Hora inválida (usa formato HH:MM).' };
    }

    const doctores = await asegurarDoctorPrincipal(clinica);
    let doctor = null;
    if (doctorId) {
        doctor = doctores.find(d => String(d._id) === String(doctorId) && d.activo);
    }
    if (!doctor) {
        doctor = doctores.find(d => d.activo);
    }
    if (!doctor) {
        return { ok: false, error: 'No hay especialistas activos en este consultorio.' };
    }

    const [citasDia, bloqueosDia] = await Promise.all([
        CitaClinica.find({
            clinica_id: clinica._id,
            doctor_id: doctor._id,
            fecha,
            estado: { $ne: 'cancelada' }
        }).lean(),
        BloqueoAgenda.find({
            clinica_id: clinica._id,
            doctor_id: doctor._id,
            fecha
        }).lean()
    ]);

    const duracion = Math.max(15, Math.min(180, Number(doctor.duracion_cita_min) || 45));
    let cupoElegido = null;

    if (origen === 'manual') {
        // El doctor/admin puede agendar a cualquier hora exacta siempre que no choque con otra cita
        const slotIni = minInicio;
        const slotFin = Math.min(minInicio + duracion, (23 * 60) + 59);

        const citaChoque = citasDia.find(c => {
            if (c.estado === 'cancelada') return false;
            const cIni = aMinutos(c.hora_inicio);
            const cFin = aMinutos(c.hora_fin);
            return cIni !== null && cFin !== null && haySolapamiento(slotIni, slotFin, cIni, cFin);
        });

        if (citaChoque) {
            return {
                ok: false,
                error: `Ese horario se cruza en ${doctor.sillon} con ${citaChoque.paciente_nombre} (${citaChoque.hora_inicio} – ${citaChoque.hora_fin}).`
            };
        }

        cupoElegido = {
            hora_inicio: deMinutos(slotIni),
            hora_fin: deMinutos(slotFin)
        };
    } else {
        // Para pacientes desde Web IA / WhatsApp: validación estricta contra cupos disponibles
        const cuposLibres = obtenerCuposLibresDoctor(doctor, fecha, citasDia, bloqueosDia);
        cupoElegido = cuposLibres.find(c => c.hora_inicio === deMinutos(minInicio));

        if (!cupoElegido) {
            const ahoraEC = obtenerAhoraEcuador();
            if (fecha < ahoraEC.fechaStr || (fecha === ahoraEC.fechaStr && minInicio <= ahoraEC.horaMinutos + 30)) {
                return { ok: false, error: 'Esa fecha u hora ya pasó. Por favor elige un horario posterior.' };
            }
            return { ok: false, error: 'Ese horario ya no está disponible en este sillón. Por favor elige otro cupo libre.' };
        }
    }

    const nuevaCita = await new CitaClinica({
        clinica_id: clinica._id,
        doctor_id: doctor._id,
        paciente_id: pacienteId || null,
        paciente_nombre: String(pacienteNombre || 'Paciente').trim(),
        paciente_telefono: String(pacienteTelefono || '').trim(),
        fecha,
        hora_inicio: cupoElegido.hora_inicio,
        hora_fin: cupoElegido.hora_fin,
        motivo: String(motivo || 'Valoración inicial').trim().substring(0, 200),
        estado: 'pendiente_confirmacion',
        origen
    }).save();

    if (pacienteId) {
        await PacienteClinica.findOneAndUpdate(
            { _id: pacienteId, clinica_id: clinica._id },
            {
                $set: {
                    estado: 'agendado',
                    doctor_id: doctor._id,
                    ultima_interaccion: new Date()
                }
            }
        ).catch(() => {});
    }

    return { ok: true, cita: nuevaCita, doctor };
}

module.exports = {
    MODELOS_GEMINI_ACTUALIZADOS,
    obtenerAhoraEcuador,
    sumarDiasFecha,
    diaSemanaDeFecha,
    formatearFechaBonita,
    aMinutos,
    deMinutos,
    crearUsuarioLimpio,
    asegurarDoctorPrincipal,
    obtenerCuposLibresDoctor,
    obtenerDisponibilidadClinica,
    agendarCitaPendiente
};