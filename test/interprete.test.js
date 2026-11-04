// Pruebas del intérprete: `npm test`.
//
// Cada error reportado por una persona real entra acá **antes** de arreglarse.
// Así no vuelve: dos veces se rompió algo que ya funcionaba y sólo se descubrió
// de casualidad.
//
// Se prueba el parser y no el resolvedor, porque el parser no depende de la
// cartelera del día: los títulos y sedes vienen de la API, pero lo que se afirma
// acá es la interpretación, que no cambia con la programación semanal.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, STOP } from '../src/parser.js';
import { movies, cinemas } from '../src/catalog.js';

const [real, cs] = [await movies(), await cinemas()];

// Los títulos que estas pruebas nombran. La cartelera cambia sola y cada vez que
// una de estas películas se iba, las pruebas que la nombraban se ponían rojas
// —catorce corridas seguidas en octubre, otra semana en noviembre— o se
// saltaban y dejaban de probar el mecanismo. Se inyectan **sólo si faltan**: con
// o sin ellas en cartelera, el intérprete se prueba igual.
const REFERENCIA = [
  'La Odisea', 'Toy Story 5', 'Moana', 'Shrek [2001]', 'Spider man Un nuevo dia',
  'El Final de la Calle Oak', 'La Noche Del Demonio Están Entre Nosotros',
  'Mi Vecino Totoro', 'Harry Potter y la Piedra Filosofal',
];
const ms = [
  ...real,
  ...REFERENCIA.filter((t) => !real.some((m) => m.title === t)).map((title, i) => ({
    id: `REF-${i}`, title, slug: title.toLowerCase().replace(/\W+/g, '-'), cinemas: [],
  })),
];
const leer = (frase) => parse(frase, { movies: ms, cinemas: cs });
const hm = (m) => (m == null ? null : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);

// Cuando una prueba nombra un título, se salta si esa película ya no está: la
// cartelera cambia sola y un build rojo por eso enseña a ignorar el rojo.
const enCartelera = (titulo) => ms.some((m) => m.title === titulo);

test('reconoce lo básico', { skip: !enCartelera('La Odisea') && 'La Odisea ya no está en cartelera' }, () => {
  const r = leer('quiero ver La Odisea mañana en Salaverry');
  assert.equal(r.movie?.title, 'La Odisea');
  assert.equal(r.cinema?.name, 'CP Salaverry');
  assert.equal(r.movieConfianza, 'alta');
});

// ── Errores reportados por usuarios ──────────────────────────────────────────

test('«pero» no es «Zona Cero»', () => {
  // Una letra de diferencia entre una palabra comunísima y un título.
  assert.equal(leer('Pero en cineplanet magdalena vi que sí').movie, null);
});

// Lo que se prueba es que un **parecido aproximado** —"nueva" a una letra de
// "nueve"— no elige título. El día que la cartelera trae un título con la
// palabra exacta ("La Nueva Focker"), la frase sí nombra algo y la premisa ya
// no aplica: la prueba se salta sola en vez de ponerse roja por algo que no
// rompimos.
const alguienSeLlama = (palabra) =>
  ms.some((m) => new RegExp(`\\b${palabra}\\b`, 'i').test(m.title));

test('«la más nueva» no es «Caballo Salvaje Nueve»', { skip: alguienSeLlama('nueva') && 'hay un título con «nueva»' }, () => {
  assert.equal(leer('la más nueva').movie, null);
});

test('«¿y dónde tiene?» no es «Donde duermen los sueños»', () => {
  assert.equal(leer('y donde tiene?').movie, null);
});

test('«the odyssey» no es «THE MAN I LOVE»', () => {
  assert.notEqual(leer('the odyssey today').movie?.title, 'FCL30: THE MAN I LOVE');
});

test('«jesús maría» es CP Salaverry, no Villa María del Triunfo', () => {
  assert.equal(leer('la odisea en jesus maria').cinema?.name, 'CP Salaverry');
});

test('«cineplanet magdalena» reconoce el distrito y no inventa un título', () => {
  const r = leer('Vi que en Cineplanet magdalena si estaba');
  assert.equal(r.movie, null);
  assert.equal(r.district, 'magdalena');
});

test('«de 5 a 7pm» se entiende como tarde, no como madrugada', () => {
  const r = leer('la odisea mañana de 5 a 7pm en trujillo');
  assert.equal(hm(r.from), '17:00');
  assert.equal(hm(r.to), '19:00');
});

test('un rango con am no queda invertido', () => {
  const r = leer('la odisea de 10 a 12 am en salaverry');
  assert.equal(hm(r.from), '10:00');
  assert.equal(hm(r.to), '12:00');
});

test('el 31 de febrero se dice, no se resuelve a hoy', () => {
  assert.match(leer('la odisea el 31 de febrero en salaverry').imposible ?? '', /no existe/);
});

test('«ayer» se dice, no se resuelve a hoy', () => {
  assert.match(leer('la odisea ayer en salaverry').imposible ?? '', /ya pasó/);
});

test('«iquitos» se reconoce como ciudad sin sede', () => {
  const r = leer('la odisea en iquitos');
  assert.equal(r.cinema, null);
  assert.equal(r.district, 'iquitos');
});

test('«real plaza» a secas no elige una sede al azar', () => {
  assert.equal(leer('la odisea en real plaza').cinema, null);
});

test('«esta noche» fija la franja de la noche', () => {
  const r = leer('la odisea esta noche en salaverry');
  assert.equal(hm(r.from), '19:00');
});

test('las palabras de género no se leen como título', () => {
  const r = leer('algo para niños en salaverry');
  assert.equal(r.movie, null);
  assert.deepEqual(r.sobrantes, []);
  assert.ok(r.genero?.generos.includes('Animación'));
});

// ── Tipeos: se aceptan, pero como sospecha ───────────────────────────────────

// Los tipeos se fabrican sobre la cartelera de hoy, no sobre títulos escritos a
// mano: esta prueba fallaba los lunes porque Moana salió de cartelera, y una
// prueba que caduca sola enseña a ignorar las alertas.

/** Cambia una letra por otra: el error de dedo más común. */
const conTipeo = (palabra) => {
  const i = Math.floor(palabra.length / 2);
  const otra = palabra[i] === 'a' ? 'e' : 'a';
  return palabra.slice(0, i) + otra + palabra.slice(i + 1);
};

/** Intercambia dos letras contiguas: el otro error de dedo más común. */
const conIntercambio = (palabra) => {
  const i = Math.floor(palabra.length / 2);
  return palabra.slice(0, i) + palabra[i + 1] + palabra[i] + palabra.slice(i + 2);
};

// Se toman títulos de una sola palabra larga y distintiva: los que la gente
// escribe de memoria y donde el tipeo importa.
// Y que el intérprete considere contenido: "película" sale en un título de la
// cartelera —"…: La película Parte 1"— y es justo una de las palabras que el
// intérprete descarta a propósito. Exigirle que la reconozca sería pedirle lo
// contrario de lo que se le pidió.
const distintiva = (w) =>
  w.length >= 6 &&
  /^[A-Za-záéíóúñ]+$/.test(w) &&
  !STOP.has(w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

const titulosLargos = ms
  .map((m) => m.title.split(/\s+/).find(distintiva))
  .filter(Boolean)
  .slice(0, 6);

for (const palabra of titulosLargos) {
  for (const [como, romper] of [['una letra cambiada', conTipeo], ['dos letras intercambiadas', conIntercambio]]) {
    const malEscrito = romper(palabra.toLowerCase());
    if (malEscrito === palabra.toLowerCase()) continue;
    test(`«${malEscrito}» (${como}) encuentra algo`, () => {
      const r = leer(`${malEscrito} en salaverry`);
      assert.ok(
        r.movie || r.movieSugerencias?.length,
        `escribir ${malEscrito} por ${palabra} no puede dejar a alguien sin nada`,
      );
      if (r.movie) {
        assert.equal(r.movieConfianza, 'media', 'un parecido nunca debería ser certeza');
      }
    });
  }
}

test('un tipeo en el título no secuestra la elección de sede', () => {
  // Un título mal escrito se parece a veces al nombre de una sede: la dicha gana.
  for (const palabra of titulosLargos.slice(0, 3)) {
    const r = leer(`${conTipeo(palabra.toLowerCase())} en salaverry`);
    assert.equal(r.cinema?.name, 'CP Salaverry', palabra);
  }
});

// ── Cantidades y fechas ──────────────────────────────────────────────────────

test('las cantidades absurdas se ignoran en vez de romper la búsqueda', () => {
  assert.equal(leer('la odisea para 50 personas en salaverry').seats, null);
  assert.equal(leer('la odisea para 0 personas en salaverry').seats, null);
  assert.equal(leer('la odisea para 4 personas en salaverry').seats, 4);
});

test('«para mí y mi novia» son dos', () => {
  assert.equal(leer('la odisea para mi y mi novia en salaverry').seats, 2);
});

test('«este fin de semana» cae en sábado', () => {
  const r = leer('la odisea este fin de semana en salaverry');
  assert.equal(new Date(`${r.date}T12:00:00Z`).getUTCDay(), 6);
});

// ── Formato e idioma: estaban en los datos y se ignoraban ────────────────────

test('«doblada» y «subtitulada» se entienden', () => {
  assert.equal(leer('la odisea doblada en salaverry').idioma?.valor, 'DOBLADA');
  assert.equal(leer('la odisea subtitulada en salaverry').idioma?.valor, 'SUBTITULAD');
  assert.equal(leer('la odisea en español en salaverry').idioma?.valor, 'DOBLADA');
});

test('«prime» y «3d» se entienden como formato', () => {
  assert.equal(leer('la odisea prime en salaverry').formato?.valor, 'PRIME');
  assert.equal(leer('la odisea en 3d en salaverry').formato?.valor, '3D');
});

test('pedir formato o idioma no deja palabras sin explicar', () => {
  for (const f of [
    'la odisea doblada en salaverry',
    'la odisea prime mañana en salaverry',
    'la odisea subtitulada en 3d en salaverry',
  ]) {
    assert.deepEqual(leer(f).sobrantes, [], f);
  }
});

// ── Funciones agotadas y sin butacas juntas ──────────────────────────────────

test('una función agotada se distingue de un fallo de red', async () => {
  const { SalaAgotada } = await import('../src/seatmap.js');
  const agotada = new SalaAgotada();
  assert.equal(agotada.agotada, true);
  assert.ok(agotada instanceof Error);
});

// ── Parecidos débiles: se ofrecen como pregunta, no se descartan ─────────────

test('«toi stori» sugiere Toy Story en vez de decir que no existe', { skip: !ms.some((m) => /Toy Story/.test(m.title)) && 'Toy Story ya no está en cartelera' }, () => {
  const r = leer('toi stori mañana hay?');
  assert.equal(r.movie, null, 'no alcanza para elegirla solo');
  assert.deepEqual(
    r.movieSugerencias.map((m) => m.title),
    ['Toy Story 5'],
  );
});

test('una pista hecha sólo de palabras comunes no se sugiere', () => {
  // "pero" coincide exacto con "Separada pero nunca sola" y no significa nada.
  assert.deepEqual(leer('Pero en cineplanet magdalena vi que sí').movieSugerencias, []);
});

// ── El título no puede robarle palabras a la sede ────────────────────────────

test(
  '«la piedra filosofal» no manda a CP Piura',
  { skip: !ms.some((m) => /Harry Potter/.test(m.title)) && 'Harry Potter ya no está en cartelera' },
  () => {
    // Reportado: al elegir Harry Potter desde la cartelera de San Miguel, salía
    // una función de Piura porque "piedra" está a dos letras de "piura".
    const r = leer('Harry Potter y la piedra filosofal [2001]');
    assert.match(r.movie?.title ?? '', /Harry Potter/);
    assert.equal(r.cinema, null, 'el título no nombra ninguna sede');
  },
);

test('la sede dicha sigue ganando cuando sí se nombra', () => {
  assert.equal(leer('harry potter en san miguel').cinema?.name, 'CP San Miguel');
});

// ── Pedir una recomendación no es nombrar una película ──────────────────────

for (const frase of ['Otra película qué recomiendes?', 'qué me recomiendas?', 'otra opción?']) {
  test(`«${frase}» se entiende como pedido de recomendación`, () => {
    const r = leer(frase);
    assert.equal(r.pideRecomendacion, true);
    assert.equal(r.movie, null);
  });
}

// ── Cuántos van casi nunca viene como número ────────────────────────────────

test('«iré solo» es una entrada, no dos', () => {
  // Reportado: decía "ire solo" y seguía sugiriendo dos butacas.
  for (const f of ['ire solo', 'voy solo', 'iré sola', 'yo solo']) {
    assert.equal(leer(f).seats, 1, f);
  }
});

test('«somos 3» y «vamos 4» fijan el grupo', () => {
  assert.equal(leer('somos 3').seats, 3);
  assert.equal(leer('vamos 4').seats, 4);
});

test('«solo quiero ver…» no significa que vaya solo', () => {
  assert.equal(leer('solo quiero ver la odisea').seats, null);
});

test('decir cuántos van no deja palabras sin explicar', () => {
  for (const f of ['ire solo', 'somos 4', 'iré sola']) {
    assert.deepEqual(leer(f).sobrantes, [], f);
  }
});

test('«iré con mi amigo» son dos, aunque venga con tipeo', () => {
  // Reportado: "ire ocn mi amigo" ofreció elegir entre Mi Vecino Totoro y
  // Juan Gabriel — "mi" coincidía con los títulos y nadie contó al amigo.
  for (const f of ['ire ocn mi amigo', 'iré con mi amigo', 'voy con mi hermana', 'con mi mamá']) {
    assert.equal(leer(f).seats, 2, f);
  }
});

test('«mi» sola no elige película', () => {
  const r = leer('ire ocn mi amigo');
  assert.equal(r.movie, null);
  assert.deepEqual(r.movieSugerencias, [], 'un posesivo no es una pista de título');
});

test('«con mis amigos» no inventa cuántos son', () => {
  assert.equal(leer('voy con mis amigos').seats, null, 'en plural hay que preguntar');
});

// El 21 de septiembre la prueba de arriba se puso roja sola: entró a cartelera
// «Amigo por ahi no es» y «iré con mi amigo» pasó a elegirla —con certeza alta,
// y encima es un estreno sin funciones—. Quién viene no es una pista de título.
// Se fabrica el título acá para que el caso no dependa de la cartelera.
test('quién viene no puede elegir película', () => {
  const conTrampa = [
    ...ms.filter((m) => !/^amigo por ahi no es$/i.test(m.title.trim())),
    { id: 'TRAMPA', title: 'Amigo por ahi no es', slug: 'amigo', cinemas: [] },
  ];
  const leerlo = (f) => parse(f, { movies: conTrampa, cinemas: cs });
  for (const f of ['ire ocn mi amigo', 'iré con mi amigo', 'voy con una amiga', 'con mis amigos']) {
    const r = leerlo(f);
    assert.notEqual(r.movie?.id, 'TRAMPA', `${f} → ${r.movie?.title}`);
    assert.deepEqual(r.sobrantes, [], f);
  }
  // Y el título, dicho de verdad, se sigue reconociendo aunque lleve «amigo».
  assert.equal(leerlo('quiero ver amigo por ahi no es en salaverry').movie?.id, 'TRAMPA');
  assert.equal(leerlo('amigo por ahi no es').movie?.id, 'TRAMPA');
});

// Hay preguntas legítimas que esta web no responde —los precios, la dulcería— y
// se dicen de frente. Pero un título puede llamarse igual: entró «A Cualquier
// Precio» a cartelera y escribir el título recibía «No sé nada sobre los
// precios». Se fabrica el título acá para no depender de la cartelera.
test('un título que suena a pregunta fuera de alcance sigue siendo un título', () => {
  const conTrampa = [
    ...ms.filter((m) => !/^a cualquier precio$/i.test(m.title.trim())),
    { id: 'TRAMPA', title: 'A Cualquier Precio', slug: 'precio', cinemas: [] },
  ];
  const leerlo = (f) => parse(f, { movies: conTrampa, cinemas: cs });
  assert.equal(leerlo('a cualquier precio').fuera, null);
  assert.equal(leerlo('a cualquier precio').movie?.id, 'TRAMPA');
  // Y preguntar de verdad por el precio se sigue diciendo de frente.
  for (const f of ['cuanto cuesta la entrada', 'que precio tienen las entradas', 'hay descuento de socio']) {
    assert.notEqual(leerlo(f).fuera, null, f);
  }
});

test(
  'el título sigue ganando cuando de verdad empieza con «mi»',
  { skip: !enCartelera('Mi Vecino Totoro') && 'Mi Vecino Totoro ya no está en cartelera' },
  () => {
    assert.equal(leer('mi vecino totoro en salaverry').movie?.title, 'Mi Vecino Totoro');
  },
);

// ── Toda sede ofrecida tiene que poder elegirse ──────────────────────────────

test('las 43 sedes se reconocen por su propio nombre', () => {
  // Reportado: la web ofreció "CP Norte" y al pulsarlo contestó que «norte» no
  // está en cartelera. Tres sedes —CP Norte, CP Mall del Sur y CP Centro Jr. De
  // La Unión— tienen nombres hechos sólo de palabras genéricas, y el guardia que
  // impide que "real plaza" elija sede al azar las borraba enteras. Una de ellas
  // resolvía además a la equivocada (CP Canto Grande).
  const fallan = cs.filter((c) => leer(c.name).cinema?.id !== c.id).map((c) => c.name);
  assert.deepEqual(fallan, [], 'ninguna sede puede ser inalcanzable por su nombre');
});

test('«real plaza» a secas sigue sin elegir una sede al azar', () => {
  // El arreglo de arriba no puede reabrir esto: sólo vale el nombre completo.
  assert.equal(leer('la odisea en real plaza').cinema, null);
});

// ── Títulos originales: acá se dice "insidious", no "La Noche del Demonio" ───

// El alias «insidious» solo vale si la película peruana está en cartelera, así
// que estas pruebas dependían de que *La Noche del Demonio* siguiera ahí. Salió
// de cartelera y tres pruebas quedaron rojas catorce corridas seguidas. Se
// inyecta el título para que el mecanismo se pruebe siempre.
const sinNoche = ms.filter((m) => !/noche del demonio/i.test(m.title));
const conNoche = [...sinNoche, { id: 'T-NOCHE', title: 'La Noche Del Demonio Están Entre Nosotros', slug: 'noche', cinemas: [] }];
const leerNoche = (frase) => parse(frase, { movies: conNoche, cinemas: cs });

test('«insidious» encuentra La Noche del Demonio', () => {
  // Reportado: estaba en cartelera y se contestó que no. La API de Cineplanet
  // no trae el título original en ningún campo, así que el puente es una tabla.
  const r = leerNoche('Quiero ver insidious');
  assert.match(r.movie?.title ?? '', /Noche Del Demonio/i);
  assert.equal(r.movieConfianza, 'alta', 'nombrar el título original no es tantear');
  assert.deepEqual(r.sobrantes, [], 'lo escrito en inglés queda explicado');
});

test('el título original convive con el resto de la frase', () => {
  const r = leerNoche('insidious en cp norte mañana');
  assert.match(r.movie?.title ?? '', /Noche Del Demonio/i);
  assert.equal(r.cinema?.name, 'CP Norte');
});

test('«the odyssey» ahora sí llega a La Odisea', { skip: !enCartelera('La Odisea') && 'La Odisea ya no está en cartelera' }, () => {
  assert.equal(leer('the odyssey').movie?.title, 'La Odisea');
});

test('una equivalencia sólo vale si esa película está en cartelera', () => {
  // "the conjuring" no debe inventar nada cuando El Conjuro no se proyecta.
  const r = leer('quiero ver the conjuring');
  const enCartelera = ms.some((m) => /conjuro/i.test(m.title));
  if (!enCartelera) assert.equal(r.movie, null);
});

test('un título original mal escrito igual llega', () => {
  // Lo trajo la bitácora en su primer minuto de vida: alguien escribió
  // "insidous", sin la segunda i, y la tabla exigía la palabra exacta.
  for (const f of ['quiero ver insidous', 'insidius en cp norte', 'the odisey']) {
    assert.notEqual(leerNoche(f).movie, null, f);
  }
  assert.deepEqual(leerNoche('quiero ver insidous').sobrantes, []);
});

// ── Responder la ciudad no puede ser un callejón sin salida ─────────────────

test('«lima» es una ciudad, nunca un título', () => {
  // La web pregunta "¿en qué distrito o provincia estás?" y la respuesta más
  // probable —27 de los 43 cines— contestaba «lima» no está en cartelera.
  const r = leer('lima');
  assert.equal(r.movie, null);
  assert.equal(r.district, 'Lima');
  assert.ok(r.lugarConSede > 1, 'Lima tiene sedes, y decir lo contrario es mentir');
  assert.deepEqual(r.sobrantes, []);
});

test('las ciudades salen de los datos, no de una lista escrita', () => {
  // Si Cineplanet abre en una ciudad nueva tiene que entenderse sin tocar nada.
  const ciudades = [...new Set(cs.map((c) => c.city).filter(Boolean))];
  const mudas = ciudades.filter((ciudad) => {
    const r = leer(`estoy en ${ciudad}`);
    return !r.cinema && !r.district;
  });
  assert.deepEqual(mudas, [], 'toda ciudad con sede debe reconocerse');
});

test('una ciudad sin sede sigue diciéndolo', () => {
  const r = leer('iquitos');
  assert.equal(r.lugarConSede, 0, 'no se puede prometer un cine que no existe');
});

// ── Un lugar dicho entero le gana a una sede que sólo se parece ─────────────

test('«puente piedra» no manda a CP Piura', () => {
  // Reportado desde la web: alguien de Lima norte terminaba a mil kilómetros
  // porque `piedra` está a dos letras de `piura`.
  for (const f of ['puente piedra', 'vivo en puente piedra']) {
    const r = leer(f);
    assert.equal(r.cinema, null, f);
    assert.equal(r.district, 'puente piedra', f);
  }
});

// El 19 de septiembre la prueba de arriba se puso roja sola: entró a cartelera
// «Tierra de mi Padre», «piedra» quedó a dos letras de «tierra», la frase eligió
// esa película y, al recalcular la sede sin las palabras del título, se saltó la
// protección y volvió a mandar a Puente Piedra a CP Piura. Se fabrica ese título
// acá para que el caso no dependa de lo que haya en cartelera.
test('un título nuevo parecido a un distrito no reabre el camino a otra ciudad', () => {
  // Si la real está en cartelera se saca: con dos títulos idénticos el caso
  // mide cuál de los dos gana, no lo que se quiere probar.
  const conTrampa = [
    ...ms.filter((m) => !/^tierra de mi padre$/i.test(m.title.trim())),
    { id: 'TRAMPA', title: 'Tierra de mi Padre', slug: 'tierra', cinemas: [] },
  ];
  for (const f of ['puente piedra', 'vivo en puente piedra', 'quiero ver algo en puente piedra']) {
    const r = parse(f, { movies: conTrampa, cinemas: cs });
    assert.equal(r.cinema, null, `${f} → ${r.cinema?.name}`);
    assert.equal(r.district, 'puente piedra', f);
    assert.notEqual(r.movie?.id, 'TRAMPA', `${f} eligió la película`);
  }
  // Y el título, dicho de verdad, se sigue reconociendo.
  assert.equal(parse('tierra de mi padre', { movies: conTrampa, cinemas: cs }).movie?.id, 'TRAMPA');
});

test('una sede sólo parecida se pregunta, no se decide', () => {
  // Mandar a alguien al cine equivocado cuesta más que una pregunta de más.
  const r = leer('quiero ver algo en salaverri');
  assert.equal(r.cinema?.name, 'CP Salaverry');
  assert.equal(r.cinemaConfianza, 'media');
});

test('la sede escrita bien sigue sin preguntar nada', () => {
  for (const f of ['la odisea en salaverry', 'la odisea en trujillo', 'harry potter en san miguel']) {
    assert.equal(leer(f).cinemaConfianza, 'alta', f);
  }
});

// ── Franjas abiertas: "de 6pm en adelante" ─────────────────────────────────

test('«de 6pm en adelante» se entiende y no deja palabras sueltas', () => {
  // Reportado por una amiga desde la web: "una como para las 6pm en adelante
  // o 5 pm" contestaba que «adelante» no está en cartelera.
  const r = leer('una como para las 6pm en adelante o 5 pm');
  assert.equal(hm(r.from), '18:00');
  assert.equal(hm(r.to), '24:00');
  assert.deepEqual(r.sobrantes, []);
  assert.equal(r.movie, null);
});

test('las palabras que acompañan una hora nunca son un título', () => {
  for (const f of [
    'de 5 para adelante',
    'a partir de las 7',
    'desde las 5',
    'antes de las 4',
    'la odisea entre 4 y 6 en salaverry',
  ]) {
    assert.deepEqual(leer(f).sobrantes, [], f);
  }
});

// ── Traído por el tráfico real del lanzamiento ──────────────────────────────

test('«san juan de miraflores» no manda a San Juan de Lurigancho', () => {
  // Reportado por la bitácora: alguien buscó Moana desde SJM y lo mandamos al
  // otro extremo de Lima. Cubría "san" y "juan" del nombre e ignoraba que la
  // persona había dicho "miraflores", que es la palabra que los distingue.
  assert.equal(leer('san juan de miraflores').cinema?.name, 'CP Mall del Sur');
  assert.equal(leer('moana en san juan de miraflores').cinema?.name, 'CP Mall del Sur');
  assert.equal(leer('san juan de lurigancho').cinema?.name, 'CP San Juan de Lurigancho');
});

test('las abreviaturas de distrito se entienden', () => {
  // "vivo en SJM" respondía "no ubico SJM".
  assert.equal(leer('vivo en SJM').cinema?.name, 'CP Mall del Sur');
  assert.equal(leer('estoy en sjl').cinema?.name, 'CP San Juan de Lurigancho');
  assert.equal(leer('en vmt').cinema?.name, 'CP Villa María del Triunfo');
});

test('una abreviatura no puede comerse una palabra común', () => {
  // "si" por San Isidro rompía «Vi que en Cineplanet magdalena sí estaba».
  assert.equal(leer('Vi que en Cineplanet magdalena si estaba').district, 'magdalena');
});

test('el género pedido sobrevive a la pregunta por el cine', async () => {
  // Traído por la bitácora: «quiero ver una película de terror» → «¿en qué
  // cine?» → «trujillo» devolvía la cartelera entera. Se preguntaba el dónde y
  // se olvidaba el qué.
  const { resolve } = await import('../src/resolve.js');
  const a = await resolve('quiero ver una pelicula de terror');
  const b = await resolve('en cineplanet trujillo', { contexto: a.contexto });
  const dicho = b.pregunta ?? b.mensaje ?? '';
  assert.match(dicho, /terror/i, 'la respuesta tiene que seguir hablando de terror');
});

test('cuando no hay del género pedido, igual se ofrece algo', async () => {
  // Nunca un callejón sin salida: o lo hay otro día, o se muestra lo que sí hay.
  const { resolve } = await import('../src/resolve.js');
  const a = await resolve('algo para niños');
  const b = await resolve('en salaverry', { contexto: a.contexto });
  assert.ok((b.opciones ?? []).length > 0 || b.pedido, 'siempre hay por dónde seguir');
});

test('un intercambio de letras es un solo error, no dos', () => {
  // Reportado: "Sherk una entrada" y "sHERK" no encontraban nada. Al teclear,
  // "sherk" por "shrek" es un dedo que se adelantó — el error más común — y la
  // cuenta simple lo cobraba doble, pasándose del margen.
  // El caso reportado, si esa película sigue dándose; y además uno fabricado
  // sobre la cartelera de hoy, que no puede caducar.
  for (const f of ['Sherk una entrada', 'sHERK']) {
    if (enCartelera('Shrek [2001]')) assert.notEqual(leer(f).movie, null, f);
  }
  if (enCartelera('La Odisea')) assert.notEqual(leer('la odisae').movie, null, 'la odisae');
  if (enCartelera('Shrek [2001]')) assert.match(leer('sherk').movie?.title ?? '', /Shrek/);

  for (const palabra of titulosLargos.slice(0, 3)) {
    const intercambiado = conIntercambio(palabra.toLowerCase());
    if (intercambiado === palabra.toLowerCase()) continue;
    const r = leer(intercambiado);
    assert.ok(
      r.movie || r.movieSugerencias?.length,
      `«${intercambiado}» por «${palabra}»: un dedo que se adelanta no puede dejar a nadie sin nada`,
    );
  }
});

test('el intercambio no abre la puerta a cualquier parecido', () => {
  // La red de siempre sigue puesta: palabras comunes no eligen título.
  assert.equal(leer('Pero en cineplanet magdalena vi que sí').movie, null);
  if (!alguienSeLlama('nueva')) assert.equal(leer('la más nueva').movie, null);
});

test('«otro cine» pide cambiar de sede, no repite la misma', async () => {
  // Reportado: se escribía "otro cine" y volvía la misma respuesta, como si no
  // hubiera escuchado. La frase no era ni un lugar ni un título.
  // La sede base se busca contra la cartelera de hoy: fijarla a mano hacía
  // fallar la prueba el día que esa película dejaba de darse ahí.
  const { resolve } = await import('../src/resolve.js');
  let a = null;
  for (const sede of cs.slice(0, 6)) {
    const lista = await resolve(`que dan hoy en ${sede.name}`);
    if (lista.estado !== 'cartelera' || !lista.opciones?.length) continue;
    const r = await resolve(lista.opciones[0].nombre, { contexto: lista.contexto });
    if (r.estado === 'ok') {
      a = { respuesta: r, sede: r.pedido.cine };
      break;
    }
  }
  if (!a) return; // sin funciones ahora mismo

  for (const f of ['otro cine', 'en otra sede', 'cambiar de cine']) {
    const b = await resolve(f, { contexto: a.respuesta.contexto });
    assert.equal(b.estado, 'elige-cine', f);
    assert.ok(b.opciones.length > 0, f);
    assert.ok(
      b.opciones.every((o) => o.nombre !== a.sede),
      `ofreció ${a.sede}, que es justo la que se quiere dejar`,
    );
  }
});

test('ceder la franja horaria se dice, no se calla', async () => {
  // Reportado por la bitácora: alguien pidió Moana "más de noche" y recibió la
  // misma función de las 15:40. Era cierto —es la única que hay— pero callarlo
  // hace que la respuesta parezca sorda.
  const { resolve } = await import('../src/resolve.js');
  const a = await resolve('moana mañana en cp san miguel');
  if (a.estado !== 'ok') return;
  const b = await resolve('mas de noche', { contexto: a.contexto });
  if (b.funcion && b.funcion.hora < '19:00') {
    assert.ok(
      (b.noUsado ?? []).some((n) => /no hay funciones/.test(n)),
      'si la función queda fuera de la franja pedida, hay que decirlo',
    );
  }
});

test('preguntar dónde siempre ofrece por dónde seguir', async () => {
  // Reportado: se preguntaba "¿en qué cine buscas algo de terror?", la persona
  // respondía "cineplanet" y recibía la misma pregunta palabra por palabra.
  const { resolve } = await import('../src/resolve.js');
  const a = await resolve('quiero ver una peli de terror, de preferencia de noche');
  assert.ok((a.opciones ?? []).length > 0, 'la pregunta necesita opciones');
  const b = await resolve('cineplanet', { contexto: a.contexto });
  assert.ok((b.opciones ?? []).length > 0, 'y la segunda vez también');
});

// Dos títulos que sólo se distinguen por un número —"…Parte 1" y "…Parte 2"—
// quedaban empatados porque los números sueltos se descartaban antes de buscar
// título. La respuesta era «¿cuál de estas?», y contestar escribiendo el título
// devolvía la misma pregunta, para siempre.
test('un número suelto distingue dos títulos que sólo se diferencian en él', () => {
  const pares = ms.filter((m) => /\b(\d+)$/.test(m.title.trim()));
  const conHermana = pares.find((m) =>
    ms.some((o) => o.id !== m.id && o.title.replace(/\d+$/, '') === m.title.replace(/\d+$/, '')),
  );
  if (!conHermana) return; // hoy la cartelera no tiene un par así
  const r = leer(conHermana.title);
  assert.equal(r.movie?.id, conHermana.id, `«${conHermana.title}» → ${r.movie?.title ?? 'nada'}`);
  assert.equal(r.movieConfianza, 'alta');
});

// Y el número que sí explica otra cosa sigue sin robarle el puesto al título:
// el "5" de "a las 5" no es "Toy Story 5".
test('una hora no se lee como el número de una saga', () => {
  const r = leer('a las 5 en salaverry');
  assert.equal(r.movie, null, `eligió ${r.movie?.title}`);
  assert.equal(hm(r.from), '16:15');
});

test('cuántos van tampoco elige película', () => {
  assert.equal(leer('somos 3').movie, null);
  assert.equal(leer('3 entradas').movie, null);
});

// Del 28 de septiembre: alguien buscó «Doom» —el comienzo de «Avengers:
// Doomsday»— y recibió «No entendí «doom»», sin ninguna pista de que la película
// estaba. Un comienzo largo de una palabra del título propone la película; no la
// afirma, porque un parecido no es una certeza. Título inventado: no depende de
// lo que haya en cartelera.
test('el comienzo de una palabra del título propone la película, sin afirmarla', () => {
  const conTrampa = [...ms, { id: 'TRAMPA', title: 'Frostmourne Chronicles', slug: 'frost', cinemas: [] }];
  const leerlo = (f) => parse(f, { movies: conTrampa, cinemas: cs });
  for (const f of ['frost', 'frostm', 'quiero ver frostmo']) {
    const r = leerlo(f);
    assert.equal(r.movie?.id, 'TRAMPA', f);
    assert.equal(r.movieConfianza, 'media', `${f}: un comienzo no es una certeza`);
  }
  // Tres letras no son un comienzo: coinciden con demasiadas palabras.
  assert.notEqual(leerlo('fro').movie?.id, 'TRAMPA');
  // Y decir el título entero sigue siendo certeza.
  assert.equal(leerlo('frostmourne chronicles').movieConfianza, 'alta');
});

// El 29 de septiembre, al barrer el catálogo: entraron «Terror en el Amazonas» y
// «Album de Familia», y con eso «terror» —la palabra más común de quien busca
// género— dejó de significar género y pasó a elegir entre esos títulos, igual
// que «con mi familia» eligió «Album de Familia» con certeza alta. Es la misma
// clase que «puente piedra» y «amigo»: un estreno desmiente una suposición.
// Títulos inyectados: no dependen de lo que haya en cartelera.
test('una palabra de género o de familia no elige película por estar en un título', () => {
  const fuera = /^(terror en la isla zeta|album de familia)$/i;
  const conTrampa = [
    ...ms.filter((m) => !fuera.test(m.title.trim())),
    { id: 'T-TERROR', title: 'Terror en la Isla Zeta', slug: 'terror', cinemas: [] },
    { id: 'T-FAMILIA', title: 'Album de Familia', slug: 'familia', cinemas: [] },
  ];
  const leerlo = (f) => parse(f, { movies: conTrampa, cinemas: cs });
  const secuestradas = [
    'terror', 'quiero ver algo de terror', 'una peli de horror', 'algo de susto',
    'familiar', 'una peli familiar',
    'con mi familia', 'voy con mi familia', 'con toda mi familia', 'para ver en familia',
    'algo para toda la familia', 'una peli para la familia',
  ].filter((f) => leerlo(f).movie?.id?.startsWith('T-'));
  assert.deepEqual(secuestradas, [], 'estas frases eligieron una película por una palabra del título');
  // El género se sigue entendiendo.
  assert.equal(leerlo('quiero ver algo de terror').genero?.dice, 'de terror');
  // Y decir el título, entero, sigue mandando.
  assert.equal(leerlo('terror en la isla zeta').movie?.id, 'T-TERROR');
  assert.equal(leerlo('album de familia').movie?.id, 'T-FAMILIA');
});

test('«cualquiera» es «me da igual», no «A Cualquier Precio»', () => {
  const conTrampa = [
    ...ms.filter((m) => !/^a cualquier precio$/i.test(m.title.trim())),
    { id: 'T-PRECIO', title: 'A Cualquier Precio', slug: 'precio', cinemas: [] },
  ];
  assert.notEqual(parse('cualquiera', { movies: conTrampa, cinemas: cs }).movie?.id, 'T-PRECIO');
  assert.equal(parse('a cualquier precio', { movies: conTrampa, cinemas: cs }).movie?.id, 'T-PRECIO');
});

test('«con mi familia» cuenta quién viene y no deja palabras sin explicar', () => {
  for (const f of ['con mi familia', 'voy con mi familia', 'con toda mi familia']) {
    const r = leer(f);
    assert.deepEqual(r.sobrantes, [], `«${f}» dejó sin explicar: ${r.sobrantes}`);
    // En plural o familia no dice cuántos: se pregunta, no se supone.
    assert.equal(r.seats, null, f);
  }
});

// ── Sesión real del 13 de octubre ────────────────────────────────────────────
//
// Alguien intentó decidir qué ver esa noche y la web no le sirvió. Cinco
// respuestas seguidas fueron una pregunta absurda o un «no entendí»:
//   «quiero ver coyote»            → «¿Te refieres a Coyote vs Acme?»
//   «También sabes si prime?»      → «¿Te refieres a Hope el primer impacto?»
//   «Ya son las 18:22»             → «No entendí «18:22»»
//   «…18 horas con 22 minutos»     → «¿Te refieres a Godzilla Minus Zero?»
// Los títulos se inventan o se inyectan: nada de esto depende de la cartelera.

const CATALOGO_INVENTADO = [
  { id: 'T-QUETZAL', title: 'Quetzalcoatl vs Dynamo', slug: 'quetzal', cinemas: [] },
  { id: 'T-DOS-A', title: 'Zarzamora Bonita', slug: 'zarza-a', cinemas: [] },
  { id: 'T-DOS-B', title: 'Zarzamora Oscura', slug: 'zarza-b', cinemas: [] },
  { id: 'T-PRIMER', title: 'Hope el Primer Impacto', slug: 'primer', cinemas: [] },
  { id: 'T-MINUS', title: 'Godzilla Minus Zero', slug: 'minus', cinemas: [] },
];
const sinInventados = ms.filter((m) => !/quetzal|zarzamora|primer impacto|godzilla minus/i.test(m.title));
const leerInv = (frase) => parse(frase, { movies: [...sinInventados, ...CATALOGO_INVENTADO], cinemas: cs });

test('una palabra distintiva que sólo está en un título lo elige, sin preguntar', () => {
  for (const f of ['quetzalcoatl', 'quiero ver quetzalcoatl', 'Iré a Plaza San Miguel y quiero ver quetzalcoatl']) {
    const r = leerInv(f);
    assert.equal(r.movie?.id, 'T-QUETZAL', f);
    assert.equal(r.movieConfianza, 'alta', `${f}: nombrar la única palabra rara es nombrar la película`);
    assert.deepEqual(r.movieSugerencias, [], f);
  }
});

test('esa regla no vale si la palabra está en dos títulos, ni si es corta o común', () => {
  // Dos títulos con «zarzamora»: no hay una sola película que elegir.
  const dos = leerInv('quiero ver zarzamora');
  assert.notEqual(dos.movieConfianza, 'alta', 'con dos candidatas no hay certeza');
  // Una palabra corta no es distintiva.
  const corto = parse('quiero ver sol', {
    movies: [...sinInventados, { id: 'T-SOL', title: 'Sol Rojo Montaña Azul', slug: 's', cinemas: [] }],
    cinemas: cs,
  });
  assert.notEqual(corto.movie?.id, 'T-SOL', 'tres letras no son una palabra distintiva');
});

test('«prime» y «doblada» preguntan por el formato, no por una película parecida', () => {
  for (const f of ['También sabes si prime?', 'hay prime', 'quiero verla en prime']) {
    const r = leerInv(f);
    assert.notEqual(r.movie?.id, 'T-PRIMER', `«${f}» eligió «Hope el Primer Impacto»`);
    // En la sesión real no fue una elección sino la pregunta «¿Te refieres a…?».
    assert.ok(
      !r.movieSugerencias.some((m) => m.id === 'T-PRIMER'),
      `«${f}» propuso «Hope el Primer Impacto»`,
    );
    assert.equal(r.formato?.valor, 'PRIME', f);
  }
  // Y decir el título entero sigue funcionando.
  assert.equal(leerInv('hope el primer impacto').movie?.id, 'T-PRIMER');
});

test('«ya son las 18:22» dice qué hora es: se busca desde entonces', () => {
  const r = leerInv('Ya son las 18:22');
  assert.equal(r.from, 18 * 60 + 22);
  assert.equal(r.to, 24 * 60);
  assert.deepEqual(r.sobrantes, [], '«18:22» no es una palabra sin explicar');
});

test('«18 horas con 22 minutos» es 18:22, y «minutos» no es «Minus»', () => {
  const r = leerInv('Me refiero que ya son las 18 horas con 22 minutos');
  assert.notEqual(r.movie?.id, 'T-MINUS', 'eligió «Godzilla Minus Zero» por «minutos»');
  assert.equal(r.from, 18 * 60 + 22);
  assert.deepEqual(r.sobrantes, [], r.sobrantes.join(' '));
});

test('una hora escrita con dos puntos se entiende aunque no diga «a las»', () => {
  const r = leerInv('quiero ver quetzalcoatl 19:30');
  assert.ok(r.from != null && r.from <= 19 * 60 + 30 && r.to >= 19 * 60 + 30, `from=${r.from} to=${r.to}`);
  assert.equal(r.movie?.id, 'T-QUETZAL');
});

test('«Real plaza» y «Plaza» dentro de un nombre de sede no son palabras sin explicar', () => {
  // Sesión del 13 de octubre: «Coyote en Real plaza Salaverry» preguntaba «¿te
  // refieres a…?» y «Plaza San Miguel» avisaba «no entendí «plaza»»: las dos
  // palabras del centro comercial bajaban la certeza de una película que se
  // había nombrado completa.
  for (const [f, sede] of [
    ['quiero ver quetzalcoatl en Real plaza Salaverry', 'CP Salaverry'],
    ['Iré a Plaza San Miguel y quiero ver quetzalcoatl', 'CP San Miguel'],
  ]) {
    const r = leerInv(f);
    assert.equal(r.cinema?.name, sede, f);
    assert.equal(r.movie?.id, 'T-QUETZAL', f);
    assert.equal(r.movieConfianza, 'alta', `${f}: la película se nombró completa`);
    assert.deepEqual(r.sobrantes, [], `${f} dejó sin explicar: ${r.sobrantes}`);
  }
});

// ── Lote de revisión del 15 de octubre ───────────────────────────────────────
// Frases corrientes que alguien escribe y que no servían.

test('«en español», «en inglés» y «en 3D» son idioma o formato, no un lugar', () => {
  // «peliculas en español» respondía «No ubico «español»»: la palabra después
  // de «en» se tomaba por un lugar que no conocemos.
  const casos = [
    ['peliculas en español', 'idioma', 'DOBLADA'],
    ['coyote vs acme en ingles', 'idioma', 'SUBTITULAD'],
    ['hay funciones en ingles en san miguel', 'idioma', 'SUBTITULAD'],
    ['funciones en 3d', 'formato', '3D'],
    ['quiero verla en xtreme', 'formato', 'XTREME'],
  ];
  for (const [f, campo, valor] of casos) {
    const r = leerInv(f);
    assert.equal(r.lugarDesconocido, null, `«${f}» tomó el idioma o el formato por un lugar: ${r.lugarDesconocido}`);
    assert.equal(r[campo]?.valor, valor, f);
  }
});

test('«quiero reír», «suspenso», «ciencia ficción» y «aventura» son géneros', () => {
  const casos = [
    ['quiero reir', 'Comedia'],
    ['algo divertido', 'Comedia'],
    ['una de suspenso', 'Thriller'],
    ['algo de thriller', 'Thriller'],
    ['ciencia ficcion', 'Ficción'],
    ['una de fantasia', 'Fantasía'],
    ['una de aventura', 'Aventura'],
  ];
  for (const [f, genero] of casos) {
    const r = leerInv(f);
    assert.ok(r.genero?.generos.includes(genero), `«${f}» no se leyó como ${genero}: ${JSON.stringify(r.genero)}`);
    assert.deepEqual(r.sobrantes, [], `«${f}» dejó sin explicar: ${r.sobrantes}`);
  }
});

test('despedirse no es una consulta: «chau» y «hasta luego» no dan «no entendí»', () => {
  for (const f of ['chau', 'chao', 'adios', 'hasta luego', 'nos vemos']) {
    assert.equal(leerInv(f).saludo, 'cortesia', f);
  }
});

test('preguntar por la duración, la clasificación o la trama se reconoce', () => {
  assert.equal(leerInv('cuanto dura quetzalcoatl').pideDatos?.includes('duracion'), true);
  assert.equal(leerInv('que clasificacion tiene quetzalcoatl').pideDatos?.includes('clasificacion'), true);
  assert.equal(leerInv('es para niños quetzalcoatl vs dynamo').pideDatos?.includes('clasificacion'), true);
  assert.equal(leerInv('de que trata quetzalcoatl').pideDatos?.includes('trama'), true);
  // Y no se confunde con pedir una película para niños.
  assert.ok(!leerInv('algo para niños').pideDatos?.length);
  for (const f of ['cuanto dura quetzalcoatl', 'de que trata quetzalcoatl']) {
    assert.deepEqual(leerInv(f).sobrantes, [], `«${f}» dejó palabras sin explicar`);
  }
});

test('«temprano» es una franja: antes de media tarde', () => {
  const r = leerInv('una funcion temprano');
  assert.equal(r.from, 0);
  assert.ok(r.to >= 12 * 60 && r.to <= 16 * 60, `to=${r.to}`);
});

test('«a la mañana», «a la tarde» y «12 de la noche» son franjas, igual que «en la mañana»', () => {
  // «quiero ir mañana a la mañana» se ignoraba: sólo se entendía «en la mañana».
  assert.deepEqual([leerInv('quiero ir a la manana').from, leerInv('quiero ir a la manana').to], [0, 12 * 60]);
  assert.equal(leerInv('una funcion a la tarde').from, 12 * 60);
  assert.equal(leerInv('una funcion a la noche').from, 19 * 60);
  const medianoche = leerInv('una funcion de las 12 de la noche');
  assert.ok(medianoche.from >= 22 * 60 && medianoche.to === 24 * 60, `from=${medianoche.from} to=${medianoche.to}`);
  const madrugada = leerInv('hay funciones de madrugada');
  assert.ok(madrugada.to <= 6 * 60, `to=${madrugada.to}`);
  assert.deepEqual(madrugada.sobrantes, [], 'madrugada es una franja, no una palabra suelta');
});

test('«con mi hijo» o «mi bebé» es pedir algo para niños', () => {
  for (const f of ['peliculas para ver con mi hijo de 5 años', 'algo para mis sobrinos', 'que vea mi bebe']) {
    assert.equal(leerInv(f).genero?.dice, 'para niños', f);
  }
});

test('pedir otro horario se reconoce y no deja palabras sin explicar', () => {
  const casos = [
    ['mas tarde', 'despues'], ['una mas tarde', 'despues'], ['la siguiente', 'despues'], ['mas noche', 'despues'],
    ['mas temprano', 'antes'],
    ['otro horario', 'otra'], ['otra funcion', 'otra'], ['hay otra hora', 'otra'],
  ];
  for (const [f, sentido] of casos) {
    const r = leerInv(f);
    assert.equal(r.otraHora, sentido, f);
    assert.deepEqual(r.sobrantes, [], `«${f}» dejó sin explicar: ${r.sobrantes}`);
  }
  // Y una hora normal no se confunde con eso.
  assert.equal(leerInv('despues de las 8').otraHora, null);
  assert.equal(leerInv('a las 9').otraHora, null);
});

test('«para 3» y «para tres» son cuántos van, no «Angry Birds 3»', () => {
  // Del hilo de revisión: tras ver una función, «para 3» se leyó como el número
  // de una saga y la conversación preguntó «¿te refieres a Angry Birds 3?».
  const conSaga = [...sinInventados.filter((m) => !/angry birds 3/i.test(m.title)), { id: 'T-SAGA', title: 'Angry Birds 3 La Pelicula', slug: 'ab', cinemas: [] }];
  for (const [f, n] of [['para 3', 3], ['para tres', 3], ['para 4', 4], ['somos 2', 2], ['para 6 personas', 6]]) {
    const r = parse(f, { movies: conSaga, cinemas: cs });
    assert.equal(r.seats, n, f);
    assert.notEqual(r.movie?.id, 'T-SAGA', f);
    assert.ok(!r.movieSugerencias.some((m) => m.id === 'T-SAGA'), `«${f}» propuso la saga`);
    assert.deepEqual(r.sobrantes, [], f);
  }
  // Pero un número que no es de personas sigue siendo un número.
  assert.equal(parse('para las 3 pm', { movies: conSaga, cinemas: cs }).seats, null);
  // «para las 3 pm» es una hora, y como tal no puede proponer la saga.
  const hora = parse('para las 3 pm', { movies: conSaga, cinemas: cs });
  assert.ok(hora.from != null, 'no se entendió como hora');
  assert.ok(!hora.movieSugerencias.some((m) => m.id === 'T-SAGA'), '«3» se leyó como el número de la saga');
  assert.equal(parse('para el 3 de noviembre', { movies: conSaga, cinemas: cs }).seats, null);
  assert.equal(parse('angry birds 3', { movies: conSaga, cinemas: cs }).movie?.id, 'T-SAGA');
});

test('«otra» sola, tras ver una película, pide otra película', () => {
  for (const f of ['otra', 'no, otra', 'otra por favor', 'otra opcion', 'otras']) {
    assert.equal(leerInv(f).otraPelicula, true, f);
  }
  // Pero «quiero otra entrada» o «otra hora» no.
  assert.equal(leerInv('otra hora').otraPelicula, false);
});

test('«cerca de mi casa» o «de mi trabajo» dicen dónde, no qué película', () => {
  // El barrido de GitHub lo detectó el 28 de octubre: entró «La casa de las
  // Galletas» y «cerca de mi casa» —una frase muy común— pasó a elegirla con
  // certeza alta. Título inyectado: no depende de lo que haya en cartelera.
  const conCasa = [
    ...ms.filter((m) => !/^la casa de las galletas$/i.test(m.title.trim())),
    { id: 'T-CASA', title: 'La casa de las Galletas', slug: 'casa', cinemas: [] },
  ];
  for (const f of ['cerca de mi casa', 'por mi casa', 'cerca de mi trabajo', 'cerca de la universidad', 'en mi casa']) {
    const r = parse(f, { movies: conCasa, cinemas: cs });
    assert.notEqual(r.movie?.id, 'T-CASA', `«${f}» eligió la película`);
    assert.ok(!r.movieSugerencias.some((m) => m.id === 'T-CASA'), `«${f}» la propuso`);
  }
  // Y el título, dicho de verdad, sigue funcionando.
  assert.equal(parse('la casa de las galletas', { movies: conCasa, cinemas: cs }).movie?.id, 'T-CASA');
  assert.equal(parse('quiero ver la casa de las galletas en san miguel', { movies: conCasa, cinemas: cs }).movie?.id, 'T-CASA');
});
