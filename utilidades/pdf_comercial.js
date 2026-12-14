const PDFDocument = require('pdfkit');
const { cargarImagenBufferPDF } = require('./pdf_clinico');

function fechaCorta(f) {
    const d = f ? new Date(f) : new Date();
    if (isNaN(d.getTime())) return '—';
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function dinero(v) {
    return `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function dibujarEncabezado(doc, clinica, logoBuf, subtitulo, codigo, fecha) {
    const colorPrimario = /^#[0-9a-f]{6}$/i.test(clinica.color_primario || '') ? clinica.color_primario : '#0B1120';
    const colorAcento = /^#[0-9a-f]{6}$/i.test(clinica.color_acento || '') ? clinica.color_acento : '#C5A059';

    doc.rect(0, 0, doc.page.width, 12).fill(colorPrimario);
    doc.rect(0, 12, doc.page.width, 3).fill(colorAcento);

    let xTxt = 44;
    if (logoBuf) {
        try { doc.image(logoBuf, 44, 26, { fit: [54, 54] }); xTxt = 108; } catch (e) {}
    }

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(15).text(clinica.nombre || 'Consultorio de Ortodoncia', xTxt, 26);
    doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
    const dir = [clinica.ciudad, clinica.direccion].filter(Boolean).join(' · ');
    if (dir) doc.text(dir, xTxt, 45, { width: 300 });
    if (clinica.telefono_whatsapp) doc.text(`WhatsApp / Tel: ${clinica.telefono_whatsapp}`, xTxt, 57);

    doc.fillColor(colorPrimario).font('Helvetica-Bold').fontSize(8.5)
        .text(subtitulo, 350, 26, { width: 201, align: 'right' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(8)
        .text(`Fecha: ${fechaCorta(fecha)} · Cód: ${codigo}`, 350, 40, { width: 201, align: 'right' });

    doc.moveTo(44, 92).lineTo(551, 92).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    return { colorPrimario, colorAcento, y: 104 };
}

function dibujarBloqueFirmas(doc, { doctor, clinica, firmaDocBuf, firmaPacBuf, nombrePaciente, cedulaPaciente, yInicio }) {
    const y = Math.max(yInicio, 635);
    // Izquierda: Doctor
    if (firmaDocBuf) {
        try { doc.image(firmaDocBuf, 68, y - 50, { fit: [175, 56], align: 'center', valign: 'bottom' }); } catch (e) {}
    }
    doc.moveTo(54, y + 10).lineTo(255, y + 10).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5)
        .text(doctor?.nombre || clinica.responsable || clinica.nombre, 54, y + 15, { width: 201, align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(8)
        .text(doctor?.especialidad || 'Ortodoncia', 54, y + 28, { width: 201, align: 'center' });
    if (doctor?.registro_profesional) {
        doc.font('Helvetica-Bold').fontSize(7.8)
            .text(`Reg. Prof: ${doctor.registro_profesional}`, 54, y + 39, { width: 201, align: 'center' });
    }

    // Derecha: Paciente / Representante
    if (firmaPacBuf) {
        try { doc.image(firmaPacBuf, 354, y - 50, { fit: [175, 56], align: 'center', valign: 'bottom' }); } catch (e) {}
    }
    doc.moveTo(340, y + 10).lineTo(541, y + 10).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5)
        .text(nombrePaciente || 'Paciente / Representante', 340, y + 15, { width: 201, align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(8)
        .text(cedulaPaciente ? `CI / ID: ${cedulaPaciente}` : 'Firma de Aceptación', 340, y + 28, { width: 201, align: 'center' });
}

// ==========================================
// 1. PDF DE COTIZACIÓN COMPARATIVA DE ORTODONCIA
// ==========================================
async function transmitirPdfCotizacion(res, { clinica, doctor, paciente, cotizacion }) {
    const [logoBuf, firmaDocBuf, firmaPacBuf] = await Promise.all([
        cargarImagenBufferPDF(clinica.logo_url),
        cargarImagenBufferPDF(doctor?.firma_url),
        cargarImagenBufferPDF(cotizacion.firma_paciente_data)
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Cotizacion_${cotizacion.codigo_documento}.pdf"`);
    doc.pipe(res);

    const head = dibujarEncabezado(doc, clinica, logoBuf, 'PRESUPUESTO DE ORTODONCIA', cotizacion.codigo_documento, cotizacion.fecha_creacion);
    let y = head.y;

    // Datos del paciente
    doc.roundedRect(44, y, 507, 52, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`Paciente: ${paciente.nombre}`, 56, y + 10, { width: 320 });
    doc.fillColor(head.colorPrimario).font('Helvetica-Bold').fontSize(9).text(`Ficha #${paciente.numero_paciente || 'S/N'}`, 395, y + 10, { width: 144, align: 'right' });
    doc.fillColor('#334155').font('Helvetica').fontSize(8.5)
        .text(`Cédula / ID: ${paciente.cedula || 'No registrada'}   ·   Tel: ${paciente.telefono || ''}   ·   Vigencia: ${cotizacion.vigencia_dias || 15} días`, 56, y + 28, { width: 485 });

    y += 66;
    doc.fillColor(head.colorPrimario).font('Helvetica-Bold').fontSize(12).text(cotizacion.titulo || 'Propuesta de Tratamiento de Ortodoncia', 44, y);
    y += 22;

    const opciones = Array.isArray(cotizacion.opciones) ? cotizacion.opciones : [];
    const dosColumnas = opciones.length === 2;
    const anchoCaja = dosColumnas ? 246 : 507;
    let maxYDespues = y;

    opciones.forEach((op, idx) => {
        const x = dosColumnas && idx === 1 ? 305 : 44;
        const aprobada = cotizacion.estado === 'aprobada' && cotizacion.opcion_aprobada_idx === idx;
        const borde = aprobada ? '#10B981' : '#CBD5E1';
        const fondoHead = aprobada ? '#065F46' : head.colorPrimario;

        doc.roundedRect(x, y, anchoCaja, 235, 8).fillAndStroke('#FFFFFF', borde);
        doc.roundedRect(x, y, anchoCaja, 32, 8).fill(fondoHead);
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10)
            .text(`${idx === 0 ? 'OPCIÓN A' : 'OPCIÓN B'}: ${op.nombre || 'Tratamiento'}${aprobada ? '  (APROBADA)' : ''}`, x + 10, y + 10, { width: anchoCaja - 20 });

        let yIn = y + 42;
        doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8.5).text(`Sistema: `, x + 12, yIn, { continued: true })
            .font('Helvetica').text(op.sistema || 'Ortodoncia');
        yIn += 15;
        doc.font('Helvetica-Bold').text(`Duración estimada: `, x + 12, yIn, { continued: true })
            .font('Helvetica').text(`${op.duracion_meses || 18} meses`);
        yIn += 18;

        doc.roundedRect(x + 10, yIn, anchoCaja - 20, 62, 6).fill('#F8FAFC');
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(14).text(dinero(op.valor_total), x + 16, yIn + 8);
        doc.fillColor('#64748B').font('Helvetica').fontSize(7.5).text('Valor total del tratamiento', x + 16, yIn + 24);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8.5)
            .text(`Entrada: ${dinero(op.entrada_inicial)}  ·  ${op.numero_cuotas || 12} cuotas de ${dinero(op.valor_cuota)}/mes`, x + 16, yIn + 42, { width: anchoCaja - 32 });

        yIn += 72;
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text('Qué incluye:', x + 12, yIn);
        yIn += 12;
        doc.font('Helvetica').fontSize(8).fillColor('#334155')
            .text(op.incluye || 'Instalación de aparatología, controles mensuales y seguimiento clínico.', x + 12, yIn, { width: anchoCaja - 24, height: 68 });

        maxYDespues = Math.max(maxYDespues, y + 248);
    });

    y = maxYDespues + 6;
    doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8.5).text('Condiciones Generales:', 44, y);
    y += 13;
    doc.font('Helvetica').fontSize(8).fillColor('#475569')
        .text('• Los valores detallados tienen una vigencia de ' + (cotizacion.vigencia_dias || 15) + ' días calendario a partir de la fecha de emisión.\n• La reposición por pérdida o despegue reiterado de brackets, aparatos removibles perdidos o procedimientos odontológicos externos (restauraciones, profilaxis, extracciones o radiografías) no se consideran incluidos salvo que figuren expresamente arriba.\n• Al firmar este presupuesto, el paciente o su representante acepta el plan financiero seleccionado.', 44, y, { width: 507, lineGap: 3 });

    dibujarBloqueFirmas(doc, {
        doctor,
        clinica,
        firmaDocBuf,
        firmaPacBuf,
        nombrePaciente: paciente.nombre_representante || paciente.nombre,
        cedulaPaciente: paciente.cedula,
        yInicio: doc.y + 42
    });

    const yPie = doc.page.height - 40;
    doc.moveTo(44, yPie - 6).lineTo(551, yPie - 6).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5)
        .text(`Presupuesto ${cotizacion.codigo_documento} emitido por ${clinica.nombre} · Estado: ${String(cotizacion.estado || 'enviada').toUpperCase()}`, 44, yPie, { width: 507, align: 'center' });

    doc.end();
}

// ==========================================
// 2. PDF LEGAL: CONSENTIMIENTO INFORMADO O ACTA DE ALTA Y RETENEDORES
// ==========================================
async function transmitirPdfLegal(res, { clinica, doctor, paciente, historia, consentimiento }) {
    const [logoBuf, firmaDocBuf, firmaPacBuf] = await Promise.all([
        cargarImagenBufferPDF(clinica.logo_url),
        cargarImagenBufferPDF(doctor?.firma_url),
        cargarImagenBufferPDF(consentimiento.firma_paciente_data)
    ]);

    const esAlta = consentimiento.tipo === 'acta_alta_retenedores';
    const titulo = esAlta ? 'ACTA DE ALTA Y ENTREGA DE RETENEDORES' : 'CONSENTIMIENTO INFORMADO DE ORTODONCIA';

    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${consentimiento.tipo}_${consentimiento.codigo_documento}.pdf"`);
    doc.pipe(res);

    const head = dibujarEncabezado(doc, clinica, logoBuf, titulo, consentimiento.codigo_documento, consentimiento.fecha_firma);
    let y = head.y;

    doc.roundedRect(44, y, 507, 50, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5)
        .text(`Paciente: ${paciente.nombre}   (Ficha #${paciente.numero_paciente || 'S/N'})`, 56, y + 10, { width: 480 });
    doc.fillColor('#334155').font('Helvetica').fontSize(8.5)
        .text(`Firmante: ${consentimiento.firmante_nombre}   ·   Cédula / ID: ${consentimiento.firmante_cedula || paciente.cedula || 'No registrada'}   ·   Sistema: ${historia?.sistema_brackets || 'Ortodoncia'}`, 56, y + 28, { width: 485 });

    y += 66;
    doc.fillColor('#0F172A').font('Helvetica').fontSize(9.2);

    const clausulas = esAlta ? [
        '1. FINALIZACIÓN DE FASE ACTIVA: Declaro que he revisado junto con el profesional tratante el resultado clínico y estético obtenido al concluir la fase activa de mi tratamiento de ortodoncia, encontrándome conforme con el retiro de la aparatología fija.',
        '2. ENTREGA DE RETENEDORES: Confirmo haber recibido en perfecto estado mis aparatos de retención (fijos y/o removibles) junto con las instrucciones detalladas de uso, higiene y conservación diaria.',
        '3. RESPONSABILIDAD SOBRE LA ESTABILIDAD (RECIDIVA): Comprendo que los dientes mantienen tendencia biológica natural a desplazarse con el paso del tiempo. El uso disciplinado de los retenedores y la asistencia a los controles de retención son indispensables para conservar los resultados logrados.',
        '4. REPOSICIÓN Y CONTROLES: Entiendo que el daño, fractura o extravío de los retenedores, así como la recidiva ocasionada por falta de uso, generarán costos adicionales por confección de nuevos aparatos o retratamiento.',
        '5. RESPALDO FOTOGRÁFICO: He sido informado(a) de que puedo descargar mi historial clínico y mi comparativa fotográfica Antes y Después desde el Portal del Paciente durante los próximos 30 días calendario.'
    ] : [
        '1. OBJETIVO Y COLABORACIÓN: He sido informado(a) sobre el diagnóstico, plan de tratamiento, duración estimada y alternativas disponibles. Comprendo que el éxito del tratamiento depende de la asistencia puntual a los controles mensuales, el cuidado de la aparatología y el uso estricto de elásticos o dispositivos indicados.',
        '2. HIGIENE BUCAL Y DESCALCIFICACIÓN: Se me ha explicado que una higiene oral deficiente o el consumo excesivo de azúcares pueden provocar inflamación gingival, manchas blancas permanentes (descalcificación) y caries alrededor de los brackets.',
        '3. RIESGOS BIOLÓGICOS PROPIOS DEL TRATAMIENTO: Comprendo que, aunque poco frecuentes, pueden presentarse acortamiento leve de raíces (reabsorción radicular), molestias temporales tras activaciones, sensibilidad dental, lesiones leves en mucosas o alteraciones en la articulación temporomandibular (ATM) preexistentes.',
        '4. DURACIÓN Y ESTABILIDAD FINAL: Entiendo que el tiempo estimado puede variar según la respuesta biológica individual, el crecimiento óseo y la cooperación del paciente. Al concluir la fase activa será obligatorio el uso de retenedores para prevenir recaídas (recidiva).',
        '5. REGISTRO CLÍNICO Y PRIVACIDAD: Declaro haber informado verazmente mis antecedentes médicos y alergias, y autorizo la toma de fotografías clínicas y registros digitales exclusivamente para diagnóstico, seguimiento de mi expediente y visualización privada en mi Portal del Paciente.'
    ];

    for (const c of clausulas) {
        doc.text(c, 44, y, { width: 507, align: 'justify', lineGap: 3.5 });
        y = doc.y + 10;
    }

    doc.font('Helvetica-Bold').fontSize(9).fillColor('#0F172A')
        .text(`En constancia de lectura, comprensión y aceptación voluntaria, se suscribe el presente documento en ${clinica.ciudad || 'Ecuador'} el ${fechaCorta(consentimiento.fecha_firma)}.`, 44, y + 6, { width: 507 });

    dibujarBloqueFirmas(doc, {
        doctor,
        clinica,
        firmaDocBuf,
        firmaPacBuf,
        nombrePaciente: consentimiento.firmante_nombre,
        cedulaPaciente: consentimiento.firmante_cedula || paciente.cedula,
        yInicio: doc.y + 42
    });

    const yPie = doc.page.height - 40;
    doc.moveTo(44, yPie - 6).lineTo(551, yPie - 6).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5)
        .text(`Documento legal firmado digitalmente en ${clinica.nombre} · Código de verificación: ${consentimiento.codigo_documento}`, 44, yPie, { width: 507, align: 'center' });

    doc.end();
}

module.exports = {
    transmitirPdfCotizacion,
    transmitirPdfLegal
};