const test = require('node:test');
const assert = require('node:assert/strict');
const {validBirthDate, birthdaysToday} = require('../today-rules.js');

const today = '2026-12-10';
const studies = [{id:'s1',codigo:'DEM-A'}, {id:'s2',codigo:'DEM-B'}];
const patient = (id, extra = {}) => ({
  id, estudioId:'s1', codigo:'DEM-' + id, fechaNacimiento:'1988-12-10',
  estado:'activo', iniciales:'XX', nombre:'Persona ficticia', email:'test@example.invalid',
  ...extra
});
const rows = (patients, extra = {}) => birthdaysToday({today, patients, studies, ...extra});
const ids = list => list.map(row => row.patientId).sort();

test('valida fecha de nacimiento gregoriana completa, incluida la fecha de hoy', () => {
  for (const dob of ['1988-12-10', '2000-02-29', '2024-02-29', today]) {
    assert.equal(validBirthDate(dob, today), true, dob);
  }
  for (const dob of ['', null, undefined, ' 1988-12-10', '10/12/1988', '1988-1-01',
    '1988-12-10T00:00:00Z', '1900-02-29', '2025-02-29', '1988-04-31',
    '1990-00-15', '1988-13-01', '1988-01-00', '2026-12-11']) {
    assert.equal(validBirthDate(dob, today), false, String(dob));
  }
});

test('incluye varios cumpleaños sin visita y devuelve sólo identificadores y códigos', () => {
  const list = rows([patient('p1'), patient('p2', {estado:'activo', estudioId:'s2',
    fechaNacimiento:'2001-12-10'}), patient('otro', {fechaNacimiento:'1988-12-11'})]);
  assert.deepEqual(list.sort((a,b) => a.patientId.localeCompare(b.patientId)), [
    {patientId:'p1', studyId:'s1', code:'DEM-p1', studyCode:'DEM-A'},
    {patientId:'p2', studyId:'s2', code:'DEM-p2', studyCode:'DEM-B'}
  ]);
  assert.deepEqual(rows([patient('p1')], {today:'2026-12-09'}), []);
  assert.deepEqual(rows([patient('p1')], {today:'2026-12-11'}), []);
});

test('omite estudios no autorizados, desconocidos o anulados incluso si hay pacientes coincidentes', () => {
  const people = [patient('visible'), patient('no-asignado', {estudioId:'s2'}),
    patient('estudio-anulado', {estudioId:'s3'}), patient('sin-estudio', {estudioId:''})];
  assert.deepEqual(ids(rows(people, {studies:[studies[0], {id:'s3',codigo:'DEM-C',anulado:true}]})), ['visible']);
  assert.deepEqual(rows(people, {studies:[]}), []);
});

test('omite fichas anuladas, fuera de seguimiento y fechas ausentes, incoherentes o futuras', () => {
  const out = rows([patient('en-screening', {estado:'screening'}), patient('sin-estado', {estado:undefined}), patient('anulado', {anulado:true}), patient('final', {estado:'finalizado'}),
    patient('retiro', {estado:'discontinuado'}), patient('fallo', {estado:'fallo'}),
    patient('sin-fecha', {fechaNacimiento:undefined}), patient('nulo', {fechaNacimiento:null}),
    patient('futuro', {fechaNacimiento:'2032-12-10'}), patient('inválido', {fechaNacimiento:'XXXX-12-10'})]);
  assert.deepEqual(out, []);
});

test('nacidos el 29/2 aparecen el 28/2 sólo en años no bisiestos y nunca el 1/3', () => {
  const people = [patient('bisiesto', {fechaNacimiento:'2000-02-29'}),
    patient('normal', {fechaNacimiento:'2000-02-28'})];
  for (const [day, expected] of [
    ['2026-02-27', []], ['2026-02-28', ['bisiesto','normal']], ['2026-03-01', []],
    ['2028-02-28', ['normal']], ['2028-02-29', ['bisiesto']], ['2028-03-01', []],
    ['2100-02-28', ['bisiesto','normal']]
  ]) {
    assert.deepEqual(ids(rows(people, {today:day})), expected, day);
  }
});
