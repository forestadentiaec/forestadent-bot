const mongoose = require('mongoose');

const insumoClinicaSchema = new mongoose.Schema({
    clinica_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Clinica', required: true },
    codigo: { type: String, default: '', trim: true },
    nombre: { type: String, required: true, trim: true },
    categoria: { type: String, default: 'Brackets', trim: true },
    unidad: { type: String, default: 'Caja', trim: true },
    stock_actual: { type: Number, default: 0, min: 0 },
    stock_minimo: { type: Number, default: 2, min: 0 },
    actualizado: { type: Date, default: Date.now }
});

insumoClinicaSchema.index({ clinica_id: 1, categoria: 1, nombre: 1 });

module.exports = mongoose.models.InsumoClinica || mongoose.model('InsumoClinica', insumoClinicaSchema);