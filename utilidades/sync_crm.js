const { Usuario } = require('../modelos/BaseDatos');

function normalizarTelefonoCRM(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) {
        limpio = '593' + limpio.substring(1);
    }
    return limpio;
}

function mapearTipoEstablecimiento(tipoClinica) {
    const t = String(tipoClinica || '').toLowerCase().trim();
    if (t === 'clinica' || t === 'clínica') return 'clínica';
    if (t === 'universidad') return 'universidad';
    return 'consultorio';
}

function combinarEtiquetasERP(actuales, esTop) {
    const lista = String(actuales || '')
        .split(',')
        .map(x => x.trim())
        .filter(Boolean)
        .filter(x => !/^aliado erp$/i.test(x) && !/^cliente top$/i.test(x));

    lista.push('Aliado ERP');
    if (esTop) lista.push('Cliente Top');
    return lista.join(', ');
}

async function sincronizarClinicaEnCRM(clinica) {
    if (!clinica) return { accion: 'omitido' };
    const tel = normalizarTelefonoCRM(clinica.telefono_whatsapp);
    if (!tel || tel.length < 7) return { accion: 'omitido' };

    const esTop = clinica.nivel_aliado === 'top';
    const tipoEst = mapearTipoEstablecimiento(clinica.tipo);

    const candidatos = [tel];
    if (tel.startsWith('593') && tel.length === 12) {
        candidatos.push('0' + tel.substring(3));
    }

    const existente = await Usuario.findOne({ telefono: { $in: candidatos } });

    if (existente) {
        existente.telefono = tel;
        if (!existente.institucion && clinica.nombre) existente.institucion = clinica.nombre;
        if (!existente.ciudad && clinica.ciudad) existente.ciudad = clinica.ciudad;
        if (!existente.direccion && clinica.direccion) existente.direccion = clinica.direccion;
        if (tipoEst && (!existente.tipo_establecimiento || existente.tipo_establecimiento === 'consultorio')) {
            existente.tipo_establecimiento = tipoEst;
        }
        existente.etiquetas = combinarEtiquetasERP(existente.etiquetas, esTop);
        await existente.save();
        return { accion: 'actualizado', usuario: existente };
    }

    const nuevo = await new Usuario({
        telefono: tel,
        nombre_whatsapp: (clinica.responsable || clinica.nombre || 'Doctor Aliado').trim(),
        ciudad: (clinica.ciudad || 'Quito').trim(),
        direccion: (clinica.direccion || '').trim(),
        especialidad: 'Ortodoncia',
        institucion: (clinica.nombre || '').trim(),
        tipo_establecimiento: tipoEst,
        etiquetas: combinarEtiquetasERP('', esTop),
        notas: `Sincronizado desde Clínicas IA (usuario: ${clinica.usuario_acceso || ''})`,
        ultima_interaccion: clinica.fecha_creacion || new Date(),
        fecha_registro: clinica.fecha_creacion || new Date()
    }).save();

    return { accion: 'creado', usuario: nuevo };
}

module.exports = {
    normalizarTelefonoCRM,
    sincronizarClinicaEnCRM
};
