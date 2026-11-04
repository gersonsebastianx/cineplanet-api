// Cuando Cineplanet no entrega los mapas de butacas.
//
// Pasa: su plataforma se cae por partes. La cartelera responde y los mapas no.
// Lo que no puede pasar es convertir «no pude mirar» en «no hay lugar»: con los
// mapas caídos, la web afirmaba «mañana ninguna película tiene lugar para 6» —
// una afirmación sobre la sala hecha sin haber visto la sala.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const original = globalThis.fetch;
globalThis.fetch = async (...args) => {
  if (String(args[0]).includes('/seatplan/')) throw new Error('mapas caídos (simulado)');
  return original(...args);
};

const { resolve } = await import('../src/resolve.js');
const { cinemas } = await import('../src/catalog.js');

test('sin mapas no se afirma que no hay lugar', async (t) => {
  let r = null;
  // Se busca una sede que **llegue al camino de las butacas**: la primera de la
  // lista puede ser chica y no tener funciones mañana (CP Alcazar), y entonces la
  // respuesta es «no hay funciones», que no mira ningún mapa y no prueba nada.
  // Y un día que tenga cartelera: Cineplanet publica la semana nueva con
  // retraso y algunos miércoles «mañana» no tiene funciones en ninguna sede.
  const sinFunciones = /no hay funciones|no tiene funciones|ya no quedan|no hay nada|todavía no publicó/i;
  const sedes = (await cinemas()).slice(0, 25);
  buscando: for (const dia of ['mañana', 'hoy']) {
    for (const c of sedes) {
      const intento = await resolve(`que dan ${dia} en ${c.name} para 6 personas`);
      if (intento.estado !== 'elige-cine' && !sinFunciones.test(intento.pregunta ?? intento.mensaje ?? '')) {
        r = intento;
        break buscando;
      }
    }
  }
  if (!r) return t.skip('sin cartelera para mañana');
  const d = r.pregunta ?? r.mensaje ?? '';
  assert.ok(!/ninguna película tiene lugar|no tiene lugar/i.test(d), `afirmó sin mirar: ${d}`);
  assert.equal(r.estado, 'cartelera', `no ofreció la cartelera: ${d}`);
  assert.match(d, /butacas/i, `no avisó que no pudo revisar las butacas: ${d}`);
});
