const PDFDocument = require('pdfkit');
const crypto = require('crypto');

async function cargarImagenBufferPDF(url) {
    if (!url || typeof url !== 'string') return null;
    try {
        if (url.startsWith('data:image/png;base64,') || url.startsWith('data:image/jpeg;base64,')) {
            const b64 = url.split(',')[1];
            return b64 ? Buffer.from(b64, 'base64') : null;
        }
        if (!url.startsWith('http://') && !url.startsWith('https://')) return null;

        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const tipo = (res.headers.get('content-type') || '').toLowerCase();
        // PDFKit soporta PNG y JPEG de forma nativa (no WebP)
        if (!tipo.includes('png') && !tipo.includes('jpeg') && !tipo.includes('jpg')) return null;

        const arr = await res.arrayBuffer();
        return Buffer.from(arr);
    } catch (e) {
        return null;
    }
}

function formatearFechaLargaEC() {
    const ahora = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const dia = ahora.getUTCDate();
    const mes = meses[ahora.getUTCMonth()];
    const anio = ahora.getUTCFullYear();
    const hh = String(ahora.getUTCHours()).padStart(2, '0');
    const mm = String(ahora.getUTCMinutes()).padStart(2, '0');
    return { fechaTexto: `${dia} de ${mes} de ${anio}`, horaTexto: `${hh}:${mm}` };
}

async function transmitirPdfClinico(res, { tipo, clinica, doctor, paciente, datos }) {
    const titulos = {
        receta: 'RECETA MÉDICA E INDICACIONES',
        certificado: 'CERTIFICADO DE ASISTENCIA ODONTOLÓGICA',
        orden_estudios: 'ORDEN DE ESTUDIOS Y RADIOGRAFÍAS'
    };
    const tituloDoc = titulos[tipo] || 'DOCUMENTO CLÍNICO';
    const { fechaTexto, horaTexto } = formatearFechaLargaEC();
    const codigoVerif = `FD-${String(clinica.slug || 'CLI').slice(0, 4).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const [logoBuf, firmaBuf] = await Promise.all([
        cargarImagenBufferPDF(clinica.logo_url),
        cargarImagenBufferPDF(doctor?.firma_url)
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const nombreArchivo = `${tipo}_pac_${paciente.numero_paciente || 'ficha'}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nombreArchivo}"`);
    doc.pipe(res);

    const colorPrimario = /^#[0-9a-f]{6}$/i.test(clinica.color_primario || '') ? clinica.color_primario : '#0B1120';
    const colorAcento = /^#[0-9a-f]{6}$/i.test(clinica.color_acento || '') ? clinica.color_acento : '#C5A059';

    // 1. ENCABEZADO DE LA CLÍNICA
    doc.rect(0, 0, doc.page.width, 14).fill(colorPrimario);
    doc.rect(0, 14, doc.page.width, 3).fill(colorAcento);

    let y = 34;
    let xTexto = 48;
    if (logoBuf) {
        try {
            doc.image(logoBuf, 48, y, { fit: [64, 64] });
            xTexto = 124;
        } catch (e) {}
    }

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(16).text(clinica.nombre || 'Consultorio de Ortodoncia', xTexto, y);
    doc.fillColor('#475569').font('Helvetica').fontSize(9);
    const lineaDir = [clinica.ciudad, clinica.direccion].filter(Boolean).join(' · ');
    if (lineaDir) doc.text(lineaDir, xTexto, y + 21, { width: 320 });
    if (clinica.telefono_whatsapp) doc.text(`WhatsApp / Tel: ${clinica.telefono_whatsapp}`, xTexto, y + 34);
    if (clinica.horarios) doc.text(`Horario: ${clinica.horarios}`, xTexto, y + 46, { width: 320 });

    doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(8)
        .text(`${clinica.ciudad || 'Ecuador'}, ${fechaTexto}`, 360, y, { width: 187, align: 'right' });
    doc.font('Helvetica').fontSize(8)
        .text(`Cód: ${codigoVerif}`, 360, y + 13, { width: 187, align: 'right' });

    y = 114;
    doc.moveTo(48, y).lineTo(547, y).strokeColor('#CBD5E1').lineWidth(1).stroke();

    // 2. TÍTULO DEL DOCUMENTO
    y += 14;
    doc.fillColor(colorPrimario).font('Helvetica-Bold').fontSize(13).text(tituloDoc, 48, y, { align: 'center', width: 499 });

    // 3. CAJA DE DATOS DEL PACIENTE
    y += 28;
    doc.roundedRect(48, y, 499, 58, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5)
        .text(`Paciente: ${paciente.nombre || ''}`, 60, y + 11, { width: 310 });
    doc.font('Helvetica').fontSize(9).fillColor('#334155')
        .text(`N.º Ficha: #${paciente.numero_paciente || 'S/N'}`, 390, y + 11, { width: 145, align: 'right' });
    doc.text(`Cédula / ID: ${paciente.cedula || 'No registrada'}`, 60, y + 27);
    doc.text(`Teléfono: ${paciente.telefono || ''}`, 390, y + 27, { width: 145, align: 'right' });
    if (paciente.nombre_representante) {
        doc.text(`Representante: ${paciente.nombre_representante}`, 60, y + 42);
    }

    // 4. CUERPO SEGÚN TIPO DE DOCUMENTO
    y += 78;
    doc.fillColor('#0F172A');

    if (tipo === 'receta') {
        doc.font('Helvetica-Bold').fontSize(11).text('Rp. / Prescripción:', 48, y);
        y += 18;
        doc.font('Helvetica').fontSize(10.5).text(datos.contenido || 'Sin detalle especificado.', 56, y, { width: 485, lineGap: 5 });
        y = Math.max(doc.y + 24, y + 120);

        if (datos.indicaciones) {
            doc.font('Helvetica-Bold').fontSize(10.5).text('Indicaciones y Cuidados:', 48, y);
            y += 16;
            doc.font('Helvetica').fontSize(10).fillColor('#334155').text(datos.indicaciones, 56, y, { width: 485, lineGap: 4 });
        }
    } else if (tipo === 'certificado') {
        const horaAtencion = datos.horario_atencion || horaTexto;
        const motivoCert = datos.motivo || 'control programado de tratamiento de ortodoncia';
        const reposo = datos.reposo ? `\n\nObservaciones / Reposo sugerido: ${datos.reposo}` : '';
        const parrafo = `Por medio de la presente certifico que el/la paciente ${paciente.nombre || ''}${paciente.cedula ? `, portador(a) del documento de identidad N.º ${paciente.cedula},` : ''} acudió a nuestra consulta el día ${fechaTexto} (aprox. ${horaAtencion}) para recibir atención por ${motivoCert}.${reposo}\n\nSe extiende el presente certificado a petición del interesado(a) para los fines académicos, laborales o administrativos que estime convenientes.`;

        doc.font('Helvetica').fontSize(11).text(parrafo, 48, y, { width: 499, align: 'justify', lineGap: 6 });
    } else if (tipo === 'orden_estudios') {
        doc.font('Helvetica-Bold').fontSize(11).text('Se solicita realizar los siguientes estudios diagnósticos:', 48, y);
        y += 20;
        const lista = Array.isArray(datos.estudios) ? datos.estudios : [];
        if (lista.length > 0) {
            doc.font('Helvetica').fontSize(10.5);
            for (const est of lista) {
                doc.text(`•  ${est}`, 60, y, { width: 480 });
                y = doc.y + 6;
            }
        }
        if (datos.contenido) {
            y += 10;
            doc.font('Helvetica-Bold').fontSize(10).text('Notas / Enfoque clínico:', 48, y);
            y += 15;
            doc.font('Helvetica').fontSize(10).fillColor('#334155').text(datos.contenido, 56, y, { width: 485, lineGap: 4 });
        }
    }

    // 5. BLOQUE DE FIRMA Y SELLO PRECARGADOS DEL DOCTOR
    const yFirma = Math.max(doc.y + 45, 595);
    if (firmaBuf) {
        try {
            doc.image(firmaBuf, 200, yFirma - 52, { fit: [195, 62], align: 'center', valign: 'bottom' });
        } catch (e) {}
    }

    doc.moveTo(185, yFirma + 14).lineTo(410, yFirma + 14).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5)
        .text(doctor?.nombre || clinica.responsable || clinica.nombre, 148, yFirma + 20, { width: 300, align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(9)
        .text(doctor?.especialidad || 'Ortodoncia y Ortopedia Maxilar', 148, yFirma + 34, { width: 300, align: 'center' });
    if (doctor?.registro_profesional) {
        doc.font('Helvetica-Bold').fontSize(8.5)
            .text(`Reg. Profesional: ${doctor.registro_profesional}`, 148, yFirma + 47, { width: 300, align: 'center' });
    }

    // 6. PIE DE VERIFICACIÓN
    const yPie = doc.page.height - 56;
    doc.moveTo(48, yPie).lineTo(547, yPie).strokeColor('#E2E8F0').lineWidth(0.7).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5)
        .text(
            `Documento emitido digitalmente por ${clinica.nombre} el ${fechaTexto} a las ${horaTexto} (Hora Ecuador) · Código de verificación: ${codigoVerif}`,
            48,
            yPie + 8,
            { width: 499, align: 'center' }
        );

    doc.end();
}

module.exports = {
    transmitirPdfClinico,
    cargarImagenBufferPDF
};