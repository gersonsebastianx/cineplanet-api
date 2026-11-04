// «Mañana no hay funciones» vs «Cineplanet todavía no publicó mañana».
//
// El 4 de noviembre, a media mañana, Cineplanet tenía 1.230 funciones para hoy y
// **34 para mañana** —sólo especiales—, 1 para el viernes y 118 para el sábado:
// la programación de la semana nueva aún no estaba publicada. La web contestaba
// «Mañana no hay funciones en CP Alcazar, pero el sábado 7 sí», que afirma algo
// que no sabemos. Lo que sí sabemos es que no está publicado.
//
// La lógica es pura y se prueba con conteos fabricados.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diaSinPublicar } from '../src/catalog.js';

const HOY = '2026-11-04';
const conteos = (o) => new Map(Object.entries(o));

test('un día próximo con una fracción de las funciones normales está sin publicar', () => {
  const c = conteos({ '2026-11-04': 1230, '2026-11-05': 34, '2026-11-06': 1, '2026-11-07': 118 });
  assert.equal(diaSinPublicar(c, '2026-11-05', HOY), true, 'mañana: 34 de 1230');
  assert.equal(diaSinPublicar(c, '2026-11-06', HOY), true);
});

test('una semana normal no se marca como sin publicar', () => {
  const c = conteos({ '2026-11-04': 1230, '2026-11-05': 1190, '2026-11-06': 1210 });
  assert.equal(diaSinPublicar(c, '2026-11-05', HOY), false);
});

test('hoy nunca está sin publicar, ni lo que queda lejos (preventas)', () => {
  const c = conteos({ '2026-11-04': 1230, '2026-11-05': 34, '2026-12-16': 1404 });
  assert.equal(diaSinPublicar(c, HOY, HOY), false);
  assert.equal(diaSinPublicar(c, '2026-12-16', HOY), false, 'preventa lejana, con funciones');
  // Un día lejano con pocas funciones tampoco se afirma: sólo se mira la semana próxima.
  assert.equal(diaSinPublicar(conteos({ '2026-11-04': 1230, '2026-12-01': 3 }), '2026-12-01', HOY), false);
});

test('en temporada baja, todo es poco y nada se marca', () => {
  const c = conteos({ '2026-11-04': 40, '2026-11-05': 38 });
  assert.equal(diaSinPublicar(c, '2026-11-05', HOY), false);
});

test('sin datos no se afirma nada', () => {
  assert.equal(diaSinPublicar(new Map(), '2026-11-05', HOY), false);
});

test('si un día de esta semana está sin publicar, la web no dice «no hay funciones»', async (t) => {
  const { funcionesPorFecha, cinemas } = await import('../src/catalog.js');
  const { resolve } = await import('../src/resolve.js');
  const { limaToday } = await import('../src/parser.js');
  const { dicho } = await import('./apoyo/salas.js');
  const hoy = limaToday();
  const conteos = await funcionesPorFecha();
  const dia = [...conteos.keys()].sort().find((d) => diaSinPublicar(conteos, d, hoy));
  if (!dia) return t.skip('toda la semana próxima está publicada');
  for (const c of (await cinemas()).slice(0, 8)) {
    const r = await resolve(`que dan ${dicho(dia)} en ${c.name}`);
    const d = r.pregunta ?? r.mensaje ?? '';
    assert.doesNotMatch(d, /no hay (nada|funciones)/i, `${c.name} ${dia}: ${d}`);
  }
});
