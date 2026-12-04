// Convierte una frase en una respuesta lista para mostrar.
//
// La regla que manda: nunca responder sólo "no hay". Si la ventana pedida está
// vacía, se ensancha por pasos y se dice qué se cambió — eso es lo que hace que
// la conversación sirva en vez de frustrar.

import { movies, cinemas, showtimes, nearest, funcionesPorFecha, diaSinPublicar } from './catalog.js';
import { edadDelCatalogo } from './api.js';
import { seatMap, bestBlocks, SalaAgotada, cabida } from './seatmap.js';
import { parse, limaToday, generoPorNombre, tokens } from './parser.js';

const MISSING = {
  movie: 'No reconocí la película. ¿Cuál quieres ver?',
  cinema: '¿En qué cine? Dime el distrito o el nombre del Cineplanet.',
};

/** Nombres propios: cada palabra en mayúscula ("San Isidro"). */
const titulo = (s) => (s ?? '').replace(/\b\w/g, (c) => c.toUpperCase());
/** Frases: sólo la primera letra ("31 de febrero no existe"). */
const cuandoTexto = (dia, today) => (dia === today ? 'hoy' : sayDate(dia, today));
/** «de mañana», pero «del sábado 7»: nunca «de el sábado». */
const deDia = (cuando) => (cuando.startsWith('el ') ? `del ${cuando.slice(3)}` : `de ${cuando}`);
/** «hoy, mañana y el viernes 3»: enumera sin afirmar más de lo que se miró. */
const unir = (xs) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);
/** Cuántos días más de la misma película y sede se prueban si uno está agotado. */
const DIAS_SIGUIENTES = 3;
/** Y cuánto se dedica a eso: la función tiene 20 s y falta todo lo demás. */
const PRESUPUESTO_DIAS_MS = 5000;
const frase = (s) => (s ?? '').charAt(0).toUpperCase() + (s ?? '').slice(1);

/**
 * Lo mínimo que hay que recordar del turno anterior para encadenar la charla.
 * Sólo identificadores: el objeto de la película arrastra todas sus funciones y
 * el contexto viaja en cada pedido.
 */
const recordar = (i) => ({
  movieId: i.movie?.id ?? null,
  cinemaId: i.cinema?.id ?? null,
  // Dónde está la persona se dice una vez ("vivo en surco") y sirve para todo
  // el resto de la charla: sin recordarlo, la segunda respuesta ofrece Pucallpa.
  coords:
    i.districtCoords ??
    (i.cinema && Number.isFinite(i.cinema.lat) ? { lat: i.cinema.lat, lon: i.cinema.lon } : null),
  date: i.date,
  from: i.from,
  to: i.to,
  seats: i.seats,
  formato: i.formato ?? null,
  idioma: i.idioma ?? null,
  // Sin esto, "quiero ver algo de terror" → "¿en qué cine?" → "trujillo"
  // devolvía la cartelera entera: se preguntaba dónde y se olvidaba el qué.
  // Se guarda el nombre visible porque el contexto viaja como JSON y la regla
  // que lo detecta no sobrevive al viaje.
  genero: i.genero?.dice ?? null,
});

/** Contestaciones de una palabra que son un «no sé» y no nombran un lugar. */
const NO_ES_UN_LUGAR = new Set(['ninguno', 'ninguna', 'ayudame', 'ayuda', 'cualquiera', 'todos', 'todas']);

/**
 * La pregunta anterior era «¿en qué ciudad o distrito?». Entonces lo que llegue
 * sin explicación **es** la respuesta a esa pregunta: un lugar que no ubicamos,
 * no una palabra sin sentido.
 *
 * De la bitácora: quien buscaba Spiderman eligió Lima y contestó «angamos» —una
 * avenida— a «¿cuál te queda cerca?». Recibió «no entendí «angamos»» y la lista
 * de países, que además borraba el Lima recién elegido. Decir «no ubico ese
 * lugar» y seguir ofreciendo sedes cerca respeta las dos cosas que dijo.
 */
const lugarQueContesta = (texto, fresco, contexto) => {
  if (contexto?.esperaba !== 'lugar') return null;
  // Si se entendió algo —una sede, un distrito, otra película— eso manda.
  if (fresco.cinema || fresco.district || fresco.cineDesconocido) return null;
  if (fresco.lugarDesconocido || fresco.movie || fresco.saludo) return null;
  if (!fresco.sobrantes.length) return null;
  // Y sólo si eso es **todo** lo que se escribió, contando las palabras tal
  // como se escribieron. Contestar «cerca de mi casa» o «no tengo idea» deja
  // suelta una palabra que no nombra ningún lugar, y responder «no ubico
  // «casa»» sería afirmar que lo es. Quien contesta un lugar lo escribe solo:
  // «angamos», «san borja».
  const escritas = texto.trim().split(/\s+/).filter(Boolean);
  if (escritas.length !== fresco.sobrantes.length) return null;
  // Y un puñado de respuestas de una palabra que son un «no sé», no un lugar.
  // Van acá y no en las palabras vacías del intérprete: ahí borrarlas cambiaría
  // cómo se buscan los títulos, y éstas sí pueden estar en uno.
  if (fresco.sobrantes.some((w) => NO_ES_UN_LUGAR.has(w))) return null;
  return fresco.sobrantes.join(' ');
};

const nowMinutesLima = () => {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

function sayDate(iso, today) {
  if (iso === today) return 'hoy';
  const d = new Date(`${iso}T12:00:00Z`);
  const t = new Date(`${today}T12:00:00Z`);
  const days = Math.round((d - t) / 864e5);
  if (days === 1) return 'mañana';
  return `el ${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/**
 * Películas del mismo género que sí tienen funciones. Cuando la pedida no está,
 * ofrecer parecidas es más útil que una lista al azar de la cartelera.
 */
async function mismoGenero(pelicula, movieList, cinemaId, today) {
  const candidatas = movieList.filter(
    (m) => m.id !== pelicula?.id && m.genre && m.genre === pelicula?.genre,
  );
  const con = [];
  for (const m of candidatas) {
    const f = stillSellable(
      await showtimes({ movie: m, cinemaIds: cinemaId ? [cinemaId] : undefined }),
      today,
    );
    if (f.length) con.push({ id: m.id, titulo: m.title, funciones: f.length });
  }
  return con.sort((a, b) => b.funciones - a.funciones).slice(0, 4);
}

/** Lo que más se está dando, para cuando no hay género del cual guiarse. */
async function loMasDado(movieList, cinemaId, today, limite = 6) {
  const con = [];
  for (const m of movieList) {
    const f = stillSellable(
      await showtimes({ movie: m, cinemaIds: cinemaId ? [cinemaId] : undefined }),
      today,
    );
    if (f.length) con.push({ id: m.id, titulo: m.title, funciones: f.length });
  }
  return con.sort((a, b) => b.funciones - a.funciones).slice(0, limite);
}

/**
 * Las ciudades con más sedes, para ofrecerlas cuando hay que preguntar dónde.
 * Salen de los datos: si Cineplanet abre en una ciudad nueva, aparece sola.
 */
function ciudadesPrincipales(cinemaList, limite = 5) {
  const cuenta = new Map();
  for (const c of cinemaList) {
    if (c.city) cuenta.set(c.city, (cuenta.get(c.city) ?? 0) + 1);
  }
  return [...cuenta.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limite)
    .map(([ciudad]) => ciudad);
}

/** Descarta funciones que ya empezaron si el día es hoy. */
const stillSellable = (list, today) => {
  const now = nowMinutesLima();
  return list.filter((s) => s.date !== today || s.minutes > now + 10);
};

/**
 * Las funciones de la película en todo el país, calculadas una sola vez.
 * Varias reglas la necesitan y la cartelera no cambia dentro de una respuesta.
 */
function funcionesEnElPais(ctx) {
  ctx.cache.pais ??= showtimes({ movie: ctx.intent.movie }).then((l) => stillSellable(l, ctx.today));
  return ctx.cache.pais;
}

/** Hasta dónde se ofrece «hoy sí hay en…»: más lejos que esto no es una alternativa. */
const MAX_KM_HOY = 25;

/**
 * Sedes cercanas donde la película **todavía** tiene función hoy.
 *
 * Existe por una sesión real: a las 18:22 alguien quería ver algo esa noche, en
 * una sede ya no quedaba nada hoy y la web contestó «mañana 14:20» sin decirle
 * que en otra, a diez kilómetros, había función a las 19:25. Es pura —recibe las
 * funciones ya filtradas— para poder probarla sin depender de la hora del día.
 *
 * @param {object} o
 * @param {Array}  o.funciones  funciones a la venta de la película, en todo el país
 * @param {Array}  o.cinemas    sedes, con lat/lon
 * @param {{lat:number,lon:number}} o.origen  desde dónde se mide
 * @param {string} o.hoy        fecha de hoy en Lima
 * @param {number|null} [o.from] minuto del día desde el que sirve
 * @param {number|null} [o.to]   minuto del día hasta el que sirve
 * @param {string|null} [o.excluir] sede de la que se viene
 */
export function sedesConFuncionHoy({ funciones, cinemas, origen, hoy, from = null, to = null, excluir = null, limite = 3, maxKm = MAX_KM_HOY }) {
  if (!origen) return [];
  const primera = new Map(); // sede → su primera función que sirve
  for (const f of funciones) {
    if (f.date !== hoy || f.cinemaId === excluir) continue;
    if (from != null && f.minutes < from) continue;
    if (to != null && f.minutes > to) continue;
    const previa = primera.get(f.cinemaId);
    if (!previa || f.minutes < previa.minutes) primera.set(f.cinemaId, f);
  }
  const sedes = [...primera.keys()].map((id) => cinemas.find((c) => c.id === id)).filter(Boolean);
  return nearest(sedes, origen, sedes.length)
    .filter((c) => c.km <= maxKm)
    .slice(0, limite)
    .map((c) => ({ id: c.id, nombre: c.name, ciudad: c.city, km: c.km, hora: primera.get(c.id).time }));
}

/** Las funciones de esa película en esa sede, también una sola vez. */
function funcionesEnLaSede(ctx) {
  ctx.cache.sede ??= showtimes({
    movie: ctx.intent.movie,
    cinemaIds: [ctx.intent.cinema.id],
  }).then((l) => stillSellable(l, ctx.today));
  return ctx.cache.sede;
}

/**
 * El orden de esta lista **es** una regla del producto: la primera que aplica
 * contesta. Antes ese orden vivía en una cadena de `if` de setecientas líneas,
 * donde cada rama nueva se colocaba razonando qué debía ir antes que qué — y
 * ese razonamiento no quedaba escrito en ninguna parte.
 *
 * `cuando` dice cuándo aplica; `responde` arma la respuesta. Una regla puede
 * devolver `null`: miró, no le sirvió, y cede el turno a la siguiente.
 *
 * Si ninguna aplica, se sigue al camino de compra: hay película y hay sede, y
 * lo que queda es elegir función y butacas.
 */
const REGLAS = [
  {
    // Lo que no se pudo usar se dice; ignorarlo en silencio es lo que hace que
    // la respuesta parezca sorda.
    nombre: 'fecha-imposible',
    cuando: ({ intent }) => !!intent.imposible,
    responde: ({ intent }) => ({
      estado: 'falta',
      pregunta: `${frase(intent.imposible)}. ¿Para cuándo lo busco?`,
      intent,
      contexto: recordar(intent),
    }),
  },

  {
    // Preguntas que no hacemos y saludos: se responden antes que nada, porque si
    // caen en la maquinaria de títulos terminan en «hola» no está en cartelera.
    nombre: 'fuera-de-lo-que-hacemos',
    cuando: ({ fresco }) => !!fresco.fuera,
    responde: ({ fresco, intent }) => ({
      estado: 'falta',
      // Sin "de + el": queda "de el estacionamiento".
      pregunta: `No sé nada sobre ${fresco.fuera}: acá sólo busco funciones y butacas, y el pago lo haces en Cineplanet. ¿Qué quieres ver?`,
      intent,
      contexto: recordar(intent),
    }),
  },

  {
    // Las butacas se eligen en Cineplanet, no acá: lo que mostramos es una
    // sugerencia sobre el mapa real. Decirlo cuesta una línea, y no decirlo
    // costó una conversación entera — «no entendí «elegir»» y la cartelera
    // encima de alguien que ya tenía su función.
    nombre: 'quien-elige-las-butacas',
    cuando: ({ fresco }) => fresco.butacasPropias,
    responde: ({ intent }) => ({
      estado: 'falta',
      pregunta:
        'Las butacas que te muestro son una sugerencia: al pulsar «Ir a comprar» se abre el mapa en Cineplanet y ahí eliges las que quieras. Acá no se reserva nada. ¿Te busco otra función?',
      intent,
      // No se pierde nada de lo que ya había elegido.
      contexto: recordar(intent),
    }),
  },

  {
    // Qué butacas quedan. Es una pregunta sobre el mapa que ya está en pantalla,
    // y se contestaba con «no entendí» y la cartelera entera — dos veces
    // seguidas, a alguien que miraba una sala sin lugar para su grupo.
    nombre: 'como-leer-el-mapa',
    cuando: ({ fresco }) => fresco.butacasLibres,
    responde: ({ intent }) => ({
      estado: 'falta',
      pregunta: intent.movie
        ? 'En el mapa, las butacas en blanco están libres y las rojas ocupadas; las que te sugiero van marcadas en color. Si no ves ninguna marcada es que no quedan juntas para tu grupo: dime cuántos van y te busco una función con lugar.'
        : intent.cinema
          ? `Dime la película y te muestro el mapa de ${intent.cinema.name}: las butacas en blanco están libres y las rojas ocupadas.`
          : 'Dime la película y el cine, y te muestro el mapa: las butacas en blanco están libres y las rojas ocupadas.',
      intent,
      contexto: recordar(intent),
    }),
  },

  {
    // Cineplanet no está sólo en el Perú y la gente lo sabe: el 19 de agosto dos
    // personas preguntaron por Chile el mismo día, y a una se le contestó "no
    // entendí «chile»" y se le volvió a pedir un distrito, tres veces. Preguntar
    // por el país es una pregunta legítima; lo honesto es decir qué cartelera
    // tenemos. Y no se olvida lo que ya se sabía: la película sobrevive.
    nombre: 'solo-cineplanet-peru',
    cuando: ({ fresco }) => fresco.fueraDelPeru || fresco.preguntaPais,
    responde: ({ fresco, intent }) => ({
      estado: 'falta',
      pregunta: fresco.otroPais
        ? `Sólo tengo la cartelera de Cineplanet Perú, así que no puedo ver funciones en ${fresco.otroPais}. ¿En qué distrito o ciudad del Perú vas al cine?`
        : 'Acá sólo está la cartelera de Cineplanet Perú. ¿En qué distrito o ciudad del Perú vas al cine?',
      intent,
      contexto: recordar(intent),
    }),
  },

  {
    nombre: 'centro-comercial-sin-sede',
    cuando: ({ fresco, intent }) => !!fresco.centroComercial && !intent.cinema,
    responde: ({ fresco, intent }) => ({
      estado: 'falta',
      pregunta: `Cineplanet no publica en qué centros comerciales está, así que no puedo confirmarte «${fresco.centroComercial}». ¿En qué distrito queda? Con eso te digo la sede más cercana.`,
      intent,
      contexto: recordar(intent),
    }),
  },

  {
    // Pidió cambiar de sede: se suelta la que veníamos usando y se ofrecen las de
    // alrededor. Antes esto caía en el camino normal, heredaba el mismo cine y
    // devolvía la misma respuesta, como si no hubiera escuchado.
    nombre: 'pide-otro-cine',
    cuando: ({ fresco }) => !!fresco.otroCine && !fresco.cinema && !fresco.district,
    responde: async ({ intent, previo, cinemaList, today }) => {
      const donde = intent.districtCoords ?? previo?.cinema ?? intent.cinema;
      // Igual que al elegir por distrito: si ya sabemos qué quiere ver, sólo se
      // ofrecen sedes donde esa película se da. Ofrecer una donde no la dan es
      // mandar a la persona a elegir dos veces.
      let candidatas = cinemaList;
      if (intent.movie) {
        const con = stillSellable(await showtimes({ movie: intent.movie }), today);
        const ids = new Set(con.map((f) => f.cinemaId));
        const conLaPelicula = cinemaList.filter((c) => ids.has(c.id));
        if (conLaPelicula.length) candidatas = conLaPelicula;
      }
      const otras = (lista) =>
        donde
          ? nearest(lista, donde, 5).filter(
              (c) => c.id !== previo?.cinema?.id && c.id !== intent.cinema?.id,
            )
          : [];

      const cerca = otras(candidatas);
      if (cerca.length) {
        return {
          estado: 'elige-cine',
          pregunta: '¿A cuál prefieres ir?',
          opciones: cerca.slice(0, 3).map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
          intent,
          // Se suelta la sede pero no dónde está la persona: eso sigue sirviendo.
          contexto: recordar({ ...intent, cinema: null }),
        };
      }

      // No hay otra sede **con esa película**: sólo se da donde ya estaba. Eso
      // hay que decirlo —callarlo era contestar «¿en qué distrito?» a quien
      // acababa de pulsar «Cambiar de cine»— y aun así ofrecer a dónde ir, con
      // la película soltada, porque lo que se pidió fue cambiar de sede.
      const sinLaPelicula = otras(cinemaList);
      if (intent.movie && sinLaPelicula.length) {
        return {
          estado: 'elige-cine',
          pregunta: `${intent.movie.title} sólo se da en ${intent.cinema?.name ?? previo?.cinema?.name}. En estas otras sedes dan otras cosas:`,
          opciones: sinLaPelicula
            .slice(0, 3)
            .map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
          intent,
          // Se suelta también la película: se acaba de decir que ahí no está.
          contexto: recordar({ ...intent, cinema: null, movie: null }),
        };
      }
      if (sinLaPelicula.length) {
        return {
          estado: 'elige-cine',
          pregunta: '¿A cuál prefieres ir?',
          opciones: sinLaPelicula
            .slice(0, 3)
            .map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
          intent,
          contexto: recordar({ ...intent, cinema: null }),
        };
      }
      // Sin saber dónde está la persona no hay cercanía que calcular: se
      // pregunta, pero con las ciudades a un toque.
      const ciudades = ciudadesPrincipales(cinemaList);
      return {
        estado: ciudades.length ? 'elige-cine' : 'falta',
        pregunta: '¿En qué ciudad o distrito? Te digo qué cines hay ahí.',
        opciones: ciudades.length ? ciudades.map((c) => ({ nombre: c })) : undefined,
        intent,
        contexto: recordar({ ...intent, cinema: null }),
      };
    },
  },

  {
    // «Otra película» es pedir cambiar, igual que «otro cine». Sin entenderlo,
    // la web devolvía la misma tarjeta a quien acababa de decir que no la quería.
    nombre: 'otra-pelicula',
    cuando: ({ fresco }) => fresco.otraPelicula && !fresco.movie,
    responde: async (ctx) => {
      const { intent } = ctx;
      const actual = intent.movie;
      // La misma consulta sin la película: la cartelera de la sede, o la
      // pregunta por el lugar si todavía no hay sede.
      const sinPelicula = { ...ctx, intent: { ...intent, movie: null } };
      const lista = (await carteleraDeLaSede(sinPelicula)) ?? preguntarQuePelicula(sinPelicula);
      if (lista.opciones && actual) {
        lista.opciones = lista.opciones.filter((o) => o.peliculaId !== actual.id);
        if (lista.estado === 'cartelera' && lista.pregunta && intent.cinema) {
          lista.pregunta = `Además de ${actual.title}, ${lista.pregunta.charAt(0).toLowerCase()}${lista.pregunta.slice(1)}`;
        }
      }
      // Se suelta la película —es de la que se quería salir—, pero se respeta
      // el contexto que armó la cartelera: si cedió el día, recuerda el día.
      lista.contexto = { ...lista.contexto, movieId: null };
      return lista;
    },
  },

  {
    nombre: 'saludo',
    cuando: ({ fresco }) => !!fresco.saludo,
    responde: ({ fresco, intent }) => {
      const abre = fresco.saludo === 'saludo' ? 'Hola. ' : '';
      // Despedirse no pide nada: contestar «dime la película…» a un «chau» es no
      // haber escuchado. Se cierra bien y se deja la puerta abierta.
      if (fresco.despedida) {
        return {
          estado: 'falta',
          pregunta: '¡Que disfrutes la función! Si quieres ver otra cosa, dime cuál.',
          intent,
          contexto: recordar(intent),
        };
      }
      return {
        estado: 'falta',
        pregunta: intent.cinema
          ? `${abre}Dime qué quieres ver y te busco función en ${intent.cinema.name}.`
          : `${abre}Dime la película, el cine y cuándo — por ejemplo «La Odisea hoy en la tarde en Salaverry».`,
        intent,
        contexto: recordar(intent),
      };
    },
  },

  {
    // Un distrito sin sede propia no es un callejón sin salida: hay uno cerca.
    // Sólo si lo nombró en este mensaje: unas coordenadas heredadas del turno
    // anterior no son un distrito recién mencionado.
    nombre: 'distrito-sin-sede-propia',
    cuando: ({ intent }) => !intent.cinema && !!intent.district && !!intent.districtCoords,
    responde: async ({ intent, cinemaList, today }) => {
      const cuantas = intent.lugarConSede ?? 0;
      // Si ya sabemos qué quiere ver, sólo se ofrecen sedes donde **esa película**
      // se da. Alguien pidió Toy Story, dijo "Lima", eligió CP Risso de nuestra
      // propia lista y ahí no la daban: le ofrecimos una puerta cerrada y tuvo
      // que volver a elegir.
      let candidatas = cinemaList;
      if (intent.movie) {
        const con = stillSellable(await showtimes({ movie: intent.movie }), today);
        const ids = new Set(con.map((f) => f.cinemaId));
        const conLaPelicula = cinemaList.filter((c) => ids.has(c.id));
        if (conLaPelicula.length) candidatas = conLaPelicula;
      }
      const cerca = nearest(candidatas, intent.districtCoords, cuantas ? 4 : 3);
      return {
        estado: 'elige-cine',
        // Decir "no hay Cineplanet en Lima" es falso 27 veces. Cuando la ciudad
        // sí tiene sedes, lo honesto es decir cuántas y ofrecer las del centro,
        // que es lo mejor que se puede saber de alguien que sólo dijo su ciudad.
        pregunta: cuantas
          ? intent.movie
            ? `${intent.movie.title} en ${titulo(intent.district)}. ¿Cuál te queda cerca?`
            : `En ${titulo(intent.district)} hay ${cuantas} ${cuantas === 1 ? 'cine' : 'cines'}. ¿Cuál te queda cerca?`
          : `No hay Cineplanet en ${titulo(intent.district)}. Los más cercanos:`,
        opciones: cerca.map((c) => ({ id: c.id, nombre: c.name, km: cuantas ? null : c.km })),
        intent,
        contexto: recordar(intent),
      };
    },
  },

  {
    // Una sede parecida es más peligrosa que una película parecida: mandar a
    // alguien de Puente Piedra a Piura son mil kilómetros, y la respuesta se ve
    // igual de segura que si fuera correcta.
    nombre: 'sede-solo-parecida',
    cuando: ({ fresco }) => !!fresco.cinema && fresco.cinemaConfianza === 'media',
    responde: ({ fresco, intent }) => {
      // Cuando la duda es entre varias, se muestran todas. Alguien contestó
      // "ate" —su distrito— y se le preguntó «¿te refieres a CP Puruchuco?»
      // ofreciendo una sola: en Ate hay dos. Acertó de casualidad, y si quería
      // la otra tenía que decir que no y empezar de nuevo.
      const empatadas = fresco.cinemaOptions?.length > 1 ? fresco.cinemaOptions : null;
      return {
        estado: empatadas ? 'elige-cine' : 'confirmar',
        pregunta: empatadas ? '¿A cuál de estas te refieres?' : `¿Te refieres a ${fresco.cinema.name}?`,
        opciones: (empatadas ?? [fresco.cinema])
          .slice(0, 4)
          .map((c) => ({ id: c.id, nombre: c.name, ciudad: c.city })),
        intent,
        // Se olvida la sede dudosa: si no era esa, heredarla repetiría el error.
        contexto: recordar({ ...intent, cinema: null, districtCoords: null }),
      };
    },
  },

  {
    // Sólo hay parecido, no certeza. Antes esto se resolvía en silencio y de ahí
    // salieron las respuestas seguras y equivocadas: preguntar cuesta un toque.
    nombre: 'pelicula-solo-parecida',
    cuando: ({ fresco }) => !!fresco.movie && fresco.movieConfianza === 'media',
    responde: ({ fresco, intent }) => {
      const opciones = fresco.movieAlternativas
        .slice(0, 3)
        .map((m) => ({ nombre: m.title, peliculaId: m.id }));
      return {
        estado: 'confirmar',
        pregunta:
          opciones.length > 1
            ? '¿Cuál de estas quieres ver?'
            : `¿Te refieres a ${fresco.movie.title}?`,
        opciones,
        intent,
        contexto: recordar({ ...intent, movie: null }),
      };
    },
  },

  {
    // Pidió una recomendación, no una película: tratar "recomiendes" como título
    // y contestar que no está en cartelera es entender lo contrario de lo dicho.
    nombre: 'pide-recomendacion',
    cuando: ({ fresco }) => !!fresco.pideRecomendacion && !fresco.movie,
    responde: async ({ intent, movieList, today }) => {
      const cine = intent.cinema;
      const lista = await loMasDado(movieList, cine?.id, today, 6);
      // Sin nada que recomendar, esta regla no tiene respuesta: cede el turno.
      if (!lista.length) return null;
      return {
        estado: 'cartelera',
        pregunta: cine
          ? `Lo más visto en ${cine.name} ahora mismo:`
          : 'Lo más visto ahora mismo:',
        opciones: lista.map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
        intent,
        contexto: recordar({ ...intent, movie: null }),
      };
    },
  },

  {
    // Hay un parecido que no alcanzó para elegir. Antes se descartaba y se
    // respondía "no está en cartelera", tirando la única pista útil.
    nombre: 'parecido-que-no-alcanzo',
    cuando: ({ fresco }) => !fresco.movie && fresco.movieSugerencias?.length > 0,
    responde: ({ fresco, intent }) => {
      const donde = intent.cinema ? ` en ${intent.cinema.name}` : '';
      const uno = fresco.movieSugerencias.length === 1;
      return {
        estado: 'confirmar',
        pregunta: uno
          ? `¿Te refieres a ${fresco.movieSugerencias[0].title}?`
          : `¿Cuál de estas quieres ver${donde}?`,
        opciones: fresco.movieSugerencias.map((m) => ({ nombre: m.title, peliculaId: m.id })),
        intent,
        contexto: recordar({ ...intent, movie: null }),
      };
    },
  },

  {
    // Quedaron palabras sin explicar. Durante mucho tiempo esto se respondía
    // afirmando que eran una película inexistente —«hola» no está en cartelera—,
    // y esa sola regla producía un tercio de las respuestas rotas.
    //
    // Que algo no se entienda no autoriza a decir qué era. Sólo se afirma "no
    // está en cartelera" cuando hay razón para creer que estaban nombrando una:
    // que se parezca a algún título. Si no, se dice lo único cierto —no se
    // entendió— y se ofrece por dónde seguir.
    //
    // Y si del mensaje sí se entendió algo —el día, la hora, el género, la sede,
    // cuántos van— una palabra suelta no puede tumbar la respuesta entera: "a las
    // 19:30" entendía la hora y contestaba «19:30» no está en cartelera. Se sigue
    // adelante y lo no usado se nombra al final, donde no estorba. Esta regla
    // reemplaza a la lista de palabras que nunca terminaba de crecer.
    //
    // Nota: para llegar hasta acá el parecido a un título ya fue descartado por
    // `parecido-que-no-alcanzo`, salvo cuando sí hay película elegida.
    nombre: 'palabras-sin-explicar',
    cuando: ({ fresco }) =>
      !fresco.movie && fresco.sobrantes.length > 0 && (parecidaATitulo(fresco) || !entendioAlgo(fresco)),
    responde: async (ctx) => {
      const { fresco, intent, movieList, cinemaList: ctxCiudades, today } = ctx;
      const dicho = fresco.sobrantes.join(' ');
      const parecida = parecidaATitulo(fresco);
      const noEntendi = parecida
        ? `Lo siento, «${dicho}» no está en cartelera`
        : `No entendí «${dicho}»`;
      // Soltar la película sólo si lo no entendido **se parece a un título**:
      // ahí están nombrando otra y heredar la anterior sería contestar por una
      // que nadie pidió. Una palabra cualquiera no es motivo para olvidar lo
      // que ya se sabía: alguien escribió "la odisea", después "chile", y a
      // partir de ahí la conversación había perdido la película. Cinco turnos,
      // ninguna función.
      const recuerdo = parecida ? { ...intent, movie: null } : intent;
      // Sin saber dónde va a ir, listar cartelera es listar la de otra punta del
      // país: qué se da depende del distrito.
      if (!intent.cinema) {
        // Si ya sabemos por dónde anda y qué quiere ver, volver a preguntar la
        // ciudad es tirar lo que acaba de decir: quien eligió Lima y escribió
        // algo que no entendimos recibía otra vez «¿Arequipa? ¿Piura?». Se dice
        // que no se entendió y se sigue con las sedes de donde está.
        if (recuerdo.movie && intent.districtCoords) {
          const conFuncion = await funcionesEnElPais(ctx);
          const sedes = [...new Set(conFuncion.map((f) => f.cinemaId))]
            .map((id) => ctxCiudades.find((c) => c.id === id))
            .filter(Boolean);
          const cerca = nearest(sedes, intent.districtCoords, 3);
          if (cerca.length) {
            return {
              estado: 'elige-cine',
              pregunta: `${noEntendi}. ${recuerdo.movie.title} está cerca en:`,
              opciones: cerca.map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
              intent,
              contexto: recordar(recuerdo),
            };
          }
        }
        // Con las ciudades a un toque, como el resto de las preguntas por el
        // lugar. Ésta se había quedado atrás: alguien escribe una película que
        // ya salió de cartelera —"toy story"— y recibía una pregunta a secas.
        const ciudades = ciudadesPrincipales(ctxCiudades);
        return {
          estado: ciudades.length ? 'elige-cine' : 'falta',
          // Y se nombra lo que sí se entendió, para que se vea que no se perdió.
          pregunta: `${noEntendi}. ¿En qué ciudad o distrito vas al cine? Te digo ${
            recuerdo.movie ? `dónde dan ${recuerdo.movie.title}` : 'qué hay ahí'
          }.`,
          opciones: ciudades.length ? ciudades.map((c) => ({ nombre: c })) : undefined,
          intent,
          contexto: recordar(recuerdo),
        };
      }
      const enCartelera = await loMasDado(movieList, intent.cinema.id, today);
      const donde = ` en ${intent.cinema.name}`;
      if (enCartelera.length) {
        return {
          estado: 'cartelera',
          pregunta: parecidaATitulo(fresco)
            ? `Lo siento, «${dicho}» no está en cartelera${donde}. Estas sí:`
            : `No entendí «${dicho}». Esto hay${donde}:`,
          opciones: enCartelera.map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
          intent,
          contexto: recordar(recuerdo),
        };
      }
      return {
        estado: 'falta',
        pregunta: `Lo siento, «${dicho}» no está en cartelera. ¿Cuál quieres ver?`,
        intent,
        contexto: recordar(recuerdo),
      };
    },
  },

  {
    // Varias sedes empatadas: preguntar es más rápido que mandar a la equivocada.
    // Va antes de preguntar por la película: «qué dan hoy en real plaza» nombra
    // seis sedes, y contestar «¿en qué ciudad vas al cine?» es no haber leído
    // que la persona ya dijo dónde. Sólo cede si la película pedida no tiene
    // funciones en ningún lado: ahí lo primero es decir eso.
    nombre: 'varias-sedes-empatadas',
    cuando: async (ctx) =>
      !!ctx.intent.cinemaOptions && (!ctx.intent.movie || (await funcionesEnElPais(ctx)).length > 0),
    responde: async (ctx) => {
      const { intent } = ctx;
      let opciones = intent.cinemaOptions;
      // Si ya se sabe la película, sólo las sedes donde se da.
      if (intent.movie) {
        const ids = new Set((await funcionesEnElPais(ctx)).map((f) => f.cinemaId));
        const conLaPelicula = opciones.filter((c) => ids.has(c.id));
        if (conLaPelicula.length) opciones = conLaPelicula;
      }
      return {
        estado: 'elige-cine',
        // «¿Cuál de estos?» con una sola opción suena a no haber mirado.
        pregunta:
          opciones.length === 1 && intent.movie
            ? `${intent.movie.title} sólo se da en ésta:`
            : '¿Cuál de estos?',
        opciones: opciones.slice(0, 6).map((c) => ({ id: c.id, nombre: c.name, ciudad: c.city })),
        intent,
        contexto: recordar(intent),
      };
    },
  },

  {
    // Va antes de la pregunta genérica: si la persona nombró un lugar, decirle
    // que no lo ubicamos usa lo que dijo. Preguntar «¿en qué ciudad vas al
    // cine?» a secas es empezar de cero, y fue lo que recibió quien escribió
    // «angamos» buscando una sede cerca.
    // Nombró un lugar que no reconocemos: decirlo es más honesto que listar sedes
    // de otra ciudad como si fueran la respuesta.
    nombre: 'lugar-desconocido',
    cuando: ({ intent }) => !intent.cinema && !!(intent.cineDesconocido || intent.lugarDesconocido),
    responde: async (ctx) => {
      const { intent, cinemaList } = ctx;
      // Sólo se afirma que no está entre los cines cuando se nombró un cine.
      // Una palabra suelta después de «en» puede ser cualquier cosa.
      const noUbico = intent.cineDesconocido
        ? `No ubico «${intent.cineDesconocido}» entre los cines de Cineplanet`
        : `No ubico «${intent.lugarDesconocido}»`;
      // Si ya se sabe la película y dónde anda la persona, lo útil es decir
      // dónde sí la dan, cerca. Preguntar el distrito a secas obligaba a
      // adivinar cómo se llama la sede que tenía en mente.
      if (intent.movie && intent.districtCoords) {
        const conFuncion = await funcionesEnElPais(ctx);
        const sedes = [...new Set(conFuncion.map((f) => f.cinemaId))]
          .map((id) => cinemaList.find((c) => c.id === id))
          .filter(Boolean);
        const cerca = nearest(sedes, intent.districtCoords, 3);
        if (cerca.length) {
          return {
            estado: 'elige-cine',
            pregunta: `${noUbico}. ${intent.movie.title} está cerca en:`,
            opciones: cerca.map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
            intent,
            contexto: recordar(intent),
          };
        }
      }
      const ciudades = ciudadesPrincipales(cinemaList);
      return {
        estado: ciudades.length ? 'elige-cine' : 'falta',
        pregunta: `${noUbico}. ¿En qué ciudad o distrito vas al cine?`,
        opciones: ciudades.length ? ciudades.map((c) => ({ nombre: c })) : undefined,
        intent,
        contexto: recordar(intent),
      };
    },
  },

  {
    // No hay película: o se lista la cartelera de la sede, o se pregunta cuál.
    nombre: 'sin-pelicula',
    cuando: ({ intent }) => !intent.movie,
    responde: async (ctx) => (await carteleraDeLaSede(ctx)) ?? preguntarQuePelicula(ctx),
  },

  {
    // Antes de preguntar por la sede: si no tiene funciones en ningún lado, pedir
    // un cine es hacerle perder el tiempo. Puede ser un estreno futuro o una que
    // ya terminó su temporada, y son mensajes distintos.
    nombre: 'sin-funciones-en-el-pais',
    cuando: async (ctx) => !!ctx.intent.movie && !(await funcionesEnElPais(ctx)).length,
    responde: async ({ intent, movieList, today }) => {
      const parecidas = await mismoGenero(intent.movie, movieList, null, today);
      const alternativas = parecidas.length ? parecidas : await loMasDado(movieList, null, today);
      const genero = intent.movie.genre?.toLowerCase();
      return {
        estado: 'cartelera',
        pregunta: intent.movie.comingSoon
          ? `${intent.movie.title} todavía no se estrena.${
              parecidas.length ? ` Mientras tanto, de ${genero} sí hay:` : ' Esto sí está en cartelera:'
            }`
          // «Ya no tiene funciones» y no «ya no está en cartelera»: Cineplanet la
          // sigue listando, y lo único que sabemos es que no queda ninguna
          // función a la venta. Una película cuya última función empezó hace
          // media hora está en cartelera todavía. (La web busca este texto para
          // olvidar la búsqueda guardada: si cambia acá, cambia allá.)
          : `Lo siento, ${intent.movie.title} ya no tiene funciones.${
              parecidas.length ? ` De ${genero} sí hay:` : ' Esto sí:'
            }`,
        opciones: alternativas.map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
        intent,
        contexto: recordar({ ...intent, movie: null }),
      };
    },
  },

  {
    nombre: 'falta-la-sede',
    cuando: ({ intent }) => !intent.cinema,
    responde: async ({ intent, cinemaList, today }) => {
      // Si ya se sabe la película, preguntar "¿en qué cine?" a secas obliga a
      // adivinar dónde la dan. Mejor mostrar las sedes que sí la tienen.
      const conFuncion = stillSellable(await showtimes({ movie: intent.movie }), today);
      const sedes = [...new Set(conFuncion.map((s) => s.cinemaId))]
        .map((id) => cinemaList.find((c) => c.id === id))
        .filter(Boolean);
      if (sedes.length) {
        // Sin saber dónde está la persona, ofrecer sedes es adivinar: la más
        // popular puede quedarle a dos horas. Mejor preguntar una vez y usarlo
        // para el resto de la conversación.
        if (!intent.districtCoords) {
          // Con las ciudades a un toque. Preguntar "¿en qué distrito estás?" a
          // secas es la fricción más repetida de la bitácora —14 de 36 turnos
          // atascados en una semana—: todas las demás preguntas ofrecen por
          // dónde seguir y ésta obligaba a escribir. Las ciudades salen de las
          // sedes que **sí** tienen la película.
          const ciudades = ciudadesPrincipales(sedes, 4);
          return {
            estado: ciudades.length ? 'elige-cine' : 'falta',
            pregunta: `${intent.movie.title} está en ${sedes.length} ${
              sedes.length === 1 ? 'cine' : 'cines'
            }. ¿En qué ciudad o distrito estás?`,
            opciones: ciudades.length ? ciudades.map((c) => ({ nombre: c })) : undefined,
            intent,
            contexto: recordar(intent),
          };
        }
        const orden = nearest(sedes, intent.districtCoords, 4);
        return {
          estado: 'elige-cine',
          pregunta: `${intent.movie.title} está en:`,
          opciones: orden.map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
          intent,
          contexto: recordar(intent),
        };
      }
      return { estado: 'falta', pregunta: MISSING.cinema, intent, contexto: recordar(intent) };
    },
  },

  {
    // Hay película y hay sede, pero ahí no la dan.
    nombre: 'no-la-dan-en-esa-sede',
    cuando: async (ctx) => !!ctx.intent.cinema && !(await funcionesEnLaSede(ctx)).length,
    responde: async (ctx) => {
      const { intent, cinemaList } = ctx;
      // Decir "no la dan acá" y callarse es un callejón sin salida, teniendo la
      // lista de dónde sí la dan a un paso. La pregunta siguiente siempre es
      // "¿y dónde entonces?", así que se responde antes de que la hagan.
      const enTodoElPais = await funcionesEnElPais(ctx);
      const sedes = [...new Set(enTodoElPais.map((s) => s.cinemaId))]
        .map((id) => cinemaList.find((c) => c.id === id))
        .filter(Boolean);
      const cerca = sedes.length ? nearest(sedes, intent.cinema, 3) : [];

      if (cerca.length) {
        return {
          estado: 'elige-cine',
          pregunta: `${intent.movie.title} no la dan en ${intent.cinema.name}. Sí en:`,
          opciones: cerca.map((c) => ({ id: c.id, nombre: c.name, km: c.km, ciudad: c.city })),
          intent,
          // Se descarta la sede elegida pero no dónde está la persona: esa sede
          // era justamente la pista de su ubicación.
          contexto: recordar({
            ...intent,
            cinema: null,
            districtCoords: intent.districtCoords ?? { lat: intent.cinema.lat, lon: intent.cinema.lon },
          }),
        };
      }
      // Inalcanzable en la práctica: si no tuviera funciones en ningún lado se
      // habría respondido más arriba. Queda por si la cartelera cambia entre
      // ambas consultas.
      return {
        estado: 'sin-cartelera',
        mensaje: `${intent.movie.title} ya no tiene funciones.`,
        intent,
        contexto: recordar(intent),
      };
    },
  },
];

/** Hay algo que se parece a un título, aunque no alcance para elegirlo. */
const parecidaATitulo = (fresco) => fresco.movieSugerencias?.length > 0;

/** Del mensaje se entendió algo más que la palabra suelta que sobró. */
const entendioAlgo = (fresco) =>
  fresco.date != null ||
  fresco.from != null ||
  fresco.genero != null ||
  fresco.formato != null ||
  fresco.idioma != null ||
  fresco.seats != null ||
  fresco.cinema != null ||
  fresco.district != null;

/**
 * "¿qué hay hoy en Salaverry?" es de lo más común que se pregunta, y la
 * cartelera está a un paso: listarla es mejor que pedir un título que todavía
 * no eligió.
 *
 * Cuando lo pedido no está, se cede en el mismo orden que en el camino de
 * compra —primero la hora, después el día— y **se dice qué se cedió**. Antes
 * sólo se cedía si había un género pedido: sin género, "¿qué dan hoy?" después
 * de la última función contestaba "¿qué quieres ver?", que es la pregunta que
 * la persona acababa de hacer. Pasadas las 22:30 eso le ocurría a 42 de las 43
 * sedes.
 *
 * Devuelve `null` si no hay sede: ahí no hay cartelera que listar.
 */
async function carteleraDeLaSede({ intent, movieList, today }) {
  if (!intent.cinema) return null;
  const dia = intent.date ?? today;
  const cine = intent.cinema.name;
  const franja = intent.said?.time ? ` ${intent.said.time}` : '';
  // Un género pedido filtra la cartelera; "para niños" además exige APT,
  // porque una animación +14 no sirve para lo que están pidiendo.
  const delGenero = (m) =>
    !intent.genero ||
    (intent.genero.generos.includes(m.genre) && (!intent.genero.apt || m.rating === 'APT'));
  const enFranja = (s) =>
    (intent.from == null && intent.to == null) ||
    (s.minutes >= (intent.from ?? 0) && s.minutes <= (intent.to ?? 24 * 60));
  // Formato e idioma pedidos: «hay prime en Salaverry» devolvía la cartelera
  // entera, como si no se hubiera dicho nada. Quien pregunta por PRIME o por
  // subtituladas está decidiendo si va; listarle lo que no cumple es peor que
  // decirle que no hay.
  const delFormato = (s) =>
    (!intent.formato || s.formats.includes(intent.formato.valor)) &&
    (!intent.idioma || s.languages.includes(intent.idioma.valor));
  const filtro = [intent.formato?.dice, intent.idioma?.dice].filter(Boolean).join(' ');
  const tipo = filtro ? ` ${filtro}` : '';
  // ¿Es que no hay, o que Cineplanet todavía no publicó ese día? Decir lo primero
  // cuando es lo segundo afirma algo que no se sabe.
  const aun = dia > today && diaSinPublicar(await funcionesPorFecha(), dia, today);

  // Una sola pasada por la cartelera de la sede: de ahí salen todas las
  // respuestas posibles, y antes se recorría hasta tres veces.
  const pedido = []; // lo pedido: género y franja, el día pedido
  const aOtraHora = []; // el género pedido ese día, a otra hora
  const delDia = []; // cualquier película, ese día
  const masAdelante = []; // el género pedido, el próximo día que lo tenga
  const cualquieraAdelante = []; // cualquier película, el próximo día que la tenga
  for (const m of movieList) {
    const f = stillSellable(
      await showtimes({ movie: m, cinemaIds: [intent.cinema.id] }),
      today,
    ).filter(delFormato);
    if (!f.length) continue;
    const hoy = f.filter((s) => s.date === dia);
    const proxima = f.filter((s) => s.date > dia).sort((a, b) => a.date.localeCompare(b.date))[0];
    if (hoy.length) delDia.push({ id: m.id, titulo: m.title });
    if (proxima) cualquieraAdelante.push({ id: m.id, titulo: m.title, dia: proxima.date });
    if (!delGenero(m)) continue;
    const enLaFranja = hoy.filter(enFranja);
    if (enLaFranja.length)
      pedido.push({ id: m.id, titulo: m.title, funciones: enLaFranja.length, rating: m.rating });
    else if (hoy.length)
      aOtraHora.push({ id: m.id, titulo: m.title, funciones: hoy.length, rating: m.rating });
    if (proxima) masAdelante.push({ id: m.id, titulo: m.title, dia: proxima.date });
  }

  const listar = (items) =>
    items.slice(0, 8).map((m) => ({ nombre: m.titulo, nota: m.rating ?? null, peliculaId: m.id }));
  const porFunciones = (a, b) => b.funciones - a.funciones;

  // 1. Lo que se pidió, tal cual — y si ya dijo cuántos van, sólo donde caben.
  //    Alguien escribió «para 6 personas» y recibió la cartelera entera,
  //    incluida la película que se acababa de llenar; después «¿qué película
  //    tiene para 6 juntas?» y la misma lista otra vez.
  if (pedido.length && intent.seats != null && intent.seats >= 2) {
    const cuando = cuandoTexto(dia, today);
    const conLugar = await conLugarPara({ intent, movieList, today }, dia, intent.seats, { limite: 6 });
    if (conLugar.length) {
      const todasJuntas = conLugar.every((o) => o.lugar === 'juntas');
      return {
        estado: 'cartelera',
        pregunta: todasJuntas
          ? `Con ${intent.seats} butacas juntas en ${cine} ${cuando}:`
          : `Con lugar para ${intent.seats} en ${cine} ${cuando}:`,
        opciones: conLugar.map((o) => ({
          nombre: o.titulo,
          // `detalle` y no `nota`: `nota` es la clasificación (APT, +14) y la web
          // no la pinta. Esto sí tiene que verse: la hora que se promete, y si
          // el grupo va separado.
          detalle: o.lugar === 'juntas' ? o.hora : `${o.hora} · separados`,
          peliculaId: o.id,
        })),
        intent,
        contexto: recordar(intent),
      };
    }
    if (conLugar.sePudoMirar) {
      return {
        estado: 'sin-cartelera',
        mensaje: `${frase(cuando)} ninguna película tiene lugar para ${intent.seats} en ${cine}. ¿Probamos otro día u otro cine?`,
        intent,
        contexto: recordar(intent),
      };
    }
    // No se pudo leer ningún mapa: se lista la cartelera sin filtrar y se dice
    // por qué. Afirmar «no hay lugar» sin haber visto la sala es inventar.
    pedido.sort(porFunciones);
    return {
      estado: 'cartelera',
      pregunta: `En ${cine} ${cuando} dan esto, pero Cineplanet no me está mostrando las butacas y no puedo decirte dónde caben ${intent.seats}:`,
      opciones: listar(pedido),
      intent,
      contexto: recordar(intent),
    };
  }
  if (pedido.length) {
    pedido.sort(porFunciones);
    const cuando = cuandoTexto(dia, today);
    return {
      estado: 'cartelera',
      // Repetir la franja pedida es lo que deja ver si se entendió bien.
      pregunta: aun
        ? // Lo que se lista es sólo lo ya cargado: decirlo, o parece toda la cartelera.
          `Cineplanet todavía no publicó toda la programación ${deDia(cuando)}. Por ahora en ${cine} hay:`
        : intent.genero
          ? `${frase(intent.genero.dice)}${filtro ? ` (${filtro})` : ''} en ${cine} ${cuando}${franja}:`
          : filtro
            ? `Con ${filtro} en ${cine} ${cuando}${franja}:`
            : `En ${cine} ${cuando}${franja} dan:`,
      opciones: listar(pedido),
      intent,
      contexto: recordar(intent),
    };
  }

  // 2. Se cede la hora antes que el día: lo mismo que se pidió, más tarde o más
  // temprano el mismo día.
  if (franja && aOtraHora.length) {
    aOtraHora.sort(porFunciones);
    return {
      estado: 'cartelera',
      // La franja va pegada a lo que falta —"no hay funciones en la tarde"— y no
      // colgando al final de la frase, donde parece otra cosa.
      pregunta: `No hay ${intent.genero ? intent.genero.nada : 'funciones'}${tipo}${franja} en ${cine} ${cuandoTexto(
        dia,
        today,
      )}, pero sí a otras horas:`,
      opciones: listar(aOtraHora),
      intent,
      // Se suelta la franja: ya se dijo que no se pudo respetar.
      contexto: recordar({ ...intent, from: null, to: null }),
    };
  }

  // 3. Ese día no hay lo pedido, pero otro día sí. Es la respuesta que se busca
  // —"hoy no, mañana sí"— y no obliga a preguntar de nuevo.
  //
  // Además, el género que publica Cineplanet es grueso y a veces desconcierta
  // —"El Final de la Calle Oak" figura como Acción— así que filtrar y callarse
  // esconde justo lo que la persona buscaba.
  const adelante = intent.genero ? masAdelante : cualquieraAdelante;
  if (adelante.length) {
    const cuandoOtro = adelante.map((m) => m.dia).sort()[0];
    const conFuncion = adelante.filter((m) => m.dia === cuandoOtro);
    // "Hoy ya no quedan funciones ahora" se contradice sola: cuando la franja
    // pedida era el reloj —"ahorita", "más tarde"— ya lo dice el "ya no quedan".
    const franjaUtil = dia === today && /^(ahora|más tarde)$/.test(intent.said?.time ?? '') ? '' : franja;
    const abre =
      dia === today
        ? intent.genero
          ? `No hay ${intent.genero.nada}${tipo} hoy${franjaUtil} en ${cine}`
          : `Hoy ya no quedan funciones${tipo}${franjaUtil} en ${cine}`
        : aun
          ? `Cineplanet todavía no publicó las funciones ${deDia(cuandoTexto(dia, today))} en ${cine}`
          : `${frase(cuandoTexto(dia, today))} no hay ${
              intent.genero ? intent.genero.nada : 'funciones'
            }${tipo}${franjaUtil} en ${cine}`;
    return {
      estado: 'cartelera',
      pregunta: `${abre}, pero ${sayDate(cuandoOtro, today)} sí:`,
      opciones: (conFuncion.length ? conFuncion : adelante)
        .slice(0, 6)
        .map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
      intent,
      // Se recuerda el día que sí tiene funciones: pulsar un título después de
      // esto debe llevar a ese día, no repetir que el pedido estaba vacío.
      contexto: recordar({ ...intent, date: cuandoOtro, from: null, to: null }),
    };
  }

  // 4. Del género pedido no hay nada, ni ese día ni después: se ofrece lo que sí
  // se da **ese mismo día**. Decir "no hay nada para niños hoy" y listar
  // películas de mañana es contradecirse en la misma respuesta.
  if (intent.genero && delDia.length) {
    return {
      estado: 'cartelera',
      pregunta: `No hay ${intent.genero.nada}${franja} en ${cine} ${cuandoTexto(dia, today)}. Esto sí:`,
      opciones: delDia.slice(0, 6).map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
      intent,
      contexto: recordar({ ...intent, genero: null }),
    };
  }

  // 5. No queda nada que ofrecer. Sin género tampoco hay pregunta que hacer:
  // decirlo es lo único honesto.
  if (!intent.genero && !delDia.length) {
    return {
      estado: 'sin-cartelera',
      mensaje: filtro
        ? `No hay funciones ${filtro} en ${cine} por ahora. ¿Pruebo en otro cine?`
        : `${cine} no tiene funciones publicadas por ahora.`,
      intent,
      contexto: recordar(intent),
    };
  }
  if (!intent.genero) return null;
  // Del género pedido no hay nada en esta sede y hoy ya no queda otra cosa (a las
  // 23:00 no queda ninguna función): decirlo y callar era un callejón. Se ofrece
  // lo que sí se da el próximo día, y si ni eso, al menos otra sede.
  // Sin nombrar la franja, "no hay nada de terror hoy" es más rotundo de lo que
  // sabemos: puede haber, sólo que no a la hora pedida.
  const noHay = `No hay ${intent.genero.nada}${franja} en ${cine} ${cuandoTexto(dia, today)}.`;
  if (cualquieraAdelante.length) {
    const cuandoOtro = cualquieraAdelante.map((m) => m.dia).sort()[0];
    return {
      estado: 'cartelera',
      pregunta: `${noHay} ${frase(cuandoTexto(cuandoOtro, today))} sí dan:`,
      opciones: cualquieraAdelante
        .filter((m) => m.dia === cuandoOtro)
        .slice(0, 6)
        .map((m) => ({ nombre: m.titulo, peliculaId: m.id })),
      intent,
      // Se suelta el género —ya se dijo que no hay— y se recuerda el día ofrecido.
      contexto: recordar({ ...intent, genero: null, date: cuandoOtro, from: null, to: null }),
    };
  }
  return {
    estado: 'cartelera',
    pregunta: `${noHay} ¿Pruebo en otro cine?`,
    opciones: [{ nombre: 'Otro cine' }],
    intent,
    contexto: recordar(intent),
  };
}

/** Sin película y sin cartelera que mostrar: se pregunta cuál. */
function preguntarQuePelicula({ intent, cinemaList }) {
  const donde = intent.cinema ? ` en ${intent.cinema.name}` : '';
  if (intent.genero && !intent.cinema) {
    return {
      estado: 'cartelera',
      pregunta: `¿En qué ciudad o distrito buscas algo ${intent.genero.dice}?`,
      // Sin opciones, quien respondía algo que no entendíamos —"cineplanet"—
      // recibía la misma pregunta palabra por palabra y abandonaba. Con las
      // ciudades a un toque siempre hay por dónde seguir.
      opciones: ciudadesPrincipales(cinemaList).map((c) => ({ nombre: c })),
      intent,
      contexto: recordar(intent),
    };
  }
  if (!intent.cinema) {
    // Sin sede y sin película, "dime el nombre de la película" no ayuda a quien
    // acaba de preguntar «¿qué películas hay?». Qué se da depende del distrito,
    // así que se pregunta eso, con las ciudades a un toque.
    const ciudades = ciudadesPrincipales(cinemaList);
    if (ciudades.length) {
      return {
        estado: 'elige-cine',
        pregunta: intent.cineDesconocido
          ? `No ubico «${intent.cineDesconocido}» entre los cines de Cineplanet. ¿En qué ciudad o distrito vas al cine? Te digo qué dan ahí.`
          : '¿En qué ciudad o distrito vas al cine? Te digo qué dan ahí.',
        opciones: ciudades.map((c) => ({ nombre: c })),
        intent,
        contexto: recordar(intent),
      };
    }
  }
  return {
    estado: 'falta',
    pregunta: `¿Qué quieres ver${donde}? Dime el nombre de la película.`,
    intent,
    contexto: recordar(intent),
  };
}

/**
 * Otras películas en la misma sede y el mismo día que **sí** tienen lugar para
 * el grupo, con la hora de la función que lo tiene.
 *
 * Se mira el mapa de una sola función por película —la más próxima— y todas a
 * la vez: son llamadas a Cineplanet, y el caso sólo aparece cuando la película
 * pedida ya se llenó, así que conviene que no haga esperar.
 */
async function otrasConLugar(ctx, dia, asientos, limite = 3) {
  return conLugarPara(ctx, dia, asientos, { excluir: ctx.intent.movie?.id, limite });
}

/**
 * Películas de la sede que ese día tienen lugar para `asientos` personas.
 * La usa también la cartelera cuando la persona ya dijo cuántos van: listarle
 * a un grupo de 6 películas donde no caben es mandarlo a elegir dos veces.
 */
async function conLugarPara({ intent, movieList, today }, dia, asientos, { excluir = null, limite = 3 } = {}) {
  const candidatas = [];
  for (const m of movieList) {
    if (m.id === excluir) continue;
    const f = stillSellable(
      await showtimes({ movie: m, cinemaIds: [intent.cinema.id] }),
      today,
    ).filter((s) => s.date === dia);
    if (f.length) candidatas.push({ pelicula: m, funciones: f });
  }
  // Primero lo que empieza antes: es lo que alguien puede ir a ver.
  candidatas.sort((a, b) => a.funciones[0].minutes - b.funciones[0].minutes);

  // Cuántos mapas se pudieron leer. Si no se leyó ninguno, «no hay lugar» no es
  // algo que sepamos: sólo que no pudimos mirar. Quien llama tiene que poder
  // distinguir una cosa de la otra.
  let leidos = 0;
  const revisadas = await Promise.all(
    candidatas.slice(0, 8).map(async ({ pelicula, funciones }) => {
      // Se miran las dos primeras funciones y se prefiere la que sienta al grupo
      // junto: es la que después elige la tarjeta. Quedarse con la primera que
      // tuviera lugar hacía que el botón prometiera «16:10 · separados» y la
      // tarjeta abriera la de las 19:00.
      let separada = null;
      for (const f of funciones.slice(0, 2)) {
        try {
          const lugar = cabida(await seatMap(f.cinemaId, f.sessionId), asientos);
          leidos += 1;
          const opcion = { id: pelicula.id, titulo: pelicula.title, hora: f.time, lugar };
          if (lugar === 'juntas') return opcion;
          if (lugar === 'sueltas' && !separada) separada = opcion;
        } catch (err) {
          // Si no se puede leer el mapa, esa función no se ofrece como segura.
          // Pero «agotada» sí es una lectura: Cineplanet contestó, y decir que
          // no pudimos revisar sería falso cuando lo que pasa es que no hay nada.
          if (err instanceof SalaAgotada) leidos += 1;
        }
      }
      return separada;
    }),
  );
  const conLugar = revisadas.filter(Boolean).sort((a, b) => a.hora.localeCompare(b.hora));
  // Juntas antes que separadas —es lo que pidió un grupo— y cada grupo por hora.
  const opciones = [
    ...conLugar.filter((o) => o.lugar === 'juntas'),
    ...conLugar.filter((o) => o.lugar === 'sueltas'),
  ].slice(0, limite);
  // «No pude mirar» sólo vale si había algo que mirar. Un día sin otras
  // películas no es una falla de Cineplanet: no hay nada que revisar, y decir
  // que no nos muestra las butacas era falso.
  opciones.sinOtras = candidatas.length === 0;
  opciones.sePudoMirar = opciones.sinOtras || leidos > 0;
  return opciones;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * Pidió «más tarde» y la que vio ya es la última (o «más temprano» y es la
 * primera). Repetirla es lo que hacía parecer sorda a la web; decirlo sin dar
 * salida sería un callejón. Se ofrece lo que sigue: el día siguiente de esa
 * película y las sedes cercanas donde todavía hay función hoy.
 */
async function sinOtraFuncion(ctx, vista, sentido, disponibles) {
  const { intent, today } = ctx;
  const hora = `${String(Math.floor(vista.min / 60)).padStart(2, '0')}:${String(vista.min % 60).padStart(2, '0')}`;
  const opciones = [];
  const siguiente = [...new Set(disponibles.filter((s) => s.date > vista.fecha).map((s) => s.date))].sort()[0];
  if (siguiente) {
    const d = new Date(`${siguiente}T12:00:00Z`);
    const dicho = cuandoTexto(siguiente, today) === 'mañana' ? 'mañana' : `${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
    opciones.push({ nombre: dicho });
  }
  if (vista.fecha === today) {
    const cerca = sedesConFuncionHoy({
      funciones: await funcionesEnElPais(ctx),
      cinemas: ctx.cinemaList,
      origen: intent.cinema && Number.isFinite(intent.cinema.lat) ? { lat: intent.cinema.lat, lon: intent.cinema.lon } : intent.districtCoords,
      hoy: today,
      excluir: intent.cinema.id,
    });
    for (const c of cerca) opciones.push({ id: c.id, nombre: c.nombre, detalle: `hoy ${c.hora}` });
  }
  // Aunque no haya día siguiente ni sedes cerca (una sede lejana, una película
  // que termina hoy), nunca se deja sin salida: siempre se puede cambiar de
  // película o de cine. El barrido lo encontró en CP Juliaca y CP Cajamarca.
  const conDestino = opciones.length > 0;
  opciones.push({ nombre: 'Otra película' }, { nombre: 'Otro cine' });
  const unica = disponibles.filter((s) => s.date === vista.fecha).length === 1;
  const queEs = unica ? 'la única' : sentido === 'despues' ? 'la última' : 'la primera';
  return {
    estado: 'cartelera',
    pregunta: `No hay ${unica ? 'otra función' : sentido === 'despues' ? 'una función más tarde' : 'una función más temprano'} de ${intent.movie.title} en ${intent.cinema.name} ${cuandoTexto(vista.fecha, today)}: la de las ${hora} es ${queEs}.${conDestino ? ' Puedo buscarte en:' : ' ¿Qué prefieres?'}`,
    opciones,
    intent,
    // La referencia se conserva: tras «no hay más tarde», «más temprano» tiene que
    // seguir siendo relativo a esa misma función y no caer en lo de siempre.
    contexto: { ...recordar(intent), horaMostrada: vista.min, fechaMostrada: vista.fecha },
  };
}

/**
 * Hay película, hay sede y hay funciones: elegir cuál, mirar el mapa de butacas
 * y armar la respuesta con el botón de compra.
 */
async function caminoDeCompra(ctx) {
  const { fresco, intent, contexto, today } = ctx;
  const all = await funcionesEnLaSede(ctx);

  // Formato e idioma son preferencias duras mientras existan funciones que las
  // cumplan; si no, se ceden y se dice, igual que con la hora.
  const cumplen = all.filter(
    (s) =>
      (!intent.formato || s.formats.includes(intent.formato.valor)) &&
      (!intent.idioma || s.languages.includes(intent.idioma.valor)),
  );
  const cedido = [];
  if ((intent.formato || intent.idioma) && !cumplen.length) {
    if (intent.formato) cedido.push(intent.formato.dice);
    if (intent.idioma) cedido.push(intent.idioma.dice);
  }
  const disponibles = cumplen.length ? cumplen : all;

  const date = intent.date ?? today;
  const inWindow = disponibles.filter(
    (s) =>
      s.date === date &&
      (intent.from == null || s.minutes >= intent.from) &&
      (intent.to == null || s.minutes <= intent.to),
  );

  // Se ensancha en el orden en que a una persona le duele menos ceder:
  // primero la hora, después el día.
  let elegidas = inWindow;
  let ajuste = null;
  if (!elegidas.length) {
    const sameDay = disponibles.filter((s) => s.date === date);
    if (sameDay.length) {
      elegidas = sameDay;
      ajuste = intent.from != null ? 'hora' : null;
    } else {
      // El día pedido no existe: se busca el más cercano, hacia adelante primero
      // y hacia atrás si la película ya termina su temporada antes de esa fecha.
      const later = disponibles.filter((s) => s.date > date);
      const earlier = disponibles.filter((s) => s.date < date);
      const target = later.length ? later[0].date : earlier.length ? earlier[earlier.length - 1].date : null;
      if (target) {
        const delDia = disponibles.filter((s) => s.date === target);
        const enVentana = delDia.filter(
          (s) =>
            (intent.from == null || s.minutes >= intent.from) &&
            (intent.to == null || s.minutes <= intent.to),
        );
        elegidas = enVentana.length ? enVentana : delDia;
        ajuste = later.length
          ? enVentana.length
            ? 'dia'
            : 'dia-y-hora'
          : 'ultimo-dia';
      }
    }
  }
  if (!elegidas.length) {
    return {
      estado: 'sin-cartelera',
      mensaje: `${intent.movie.title} no tiene más funciones en ${intent.cinema.name}.`,
      intent,
      contexto: recordar(intent),
    };
  }

  // «Más tarde», «más temprano», «otro horario»: relativos a la función que ya se
  // vio, no al reloj. Se parte de ahí y nunca se vuelve a mostrar la misma.
  let relativa = null;
  const vista = contexto?.horaMostrada != null ? { min: contexto.horaMostrada, fecha: contexto.fechaMostrada } : null;
  if (vista && fresco.otroDia) {
    const siguiente = [...new Set(disponibles.filter((s) => s.date > vista.fecha).map((s) => s.date))].sort()[0];
    if (!siguiente) {
      return {
        estado: 'cartelera',
        pregunta: `${intent.movie.title} no tiene más días en ${intent.cinema.name}: ${cuandoTexto(vista.fecha, today)} es el último. ¿La busco en otro cine?`,
        opciones: [{ nombre: 'Otro cine' }],
        intent,
        contexto: recordar(intent),
      };
    }
    elegidas = disponibles.filter((s) => s.date === siguiente).sort((a, b) => a.minutes - b.minutes);
    ajuste = null;
    relativa = 'dia';
    intent.from = null;
    intent.to = null;
    intent.said = { ...intent.said, time: null };
  } else if (vista && fresco.otraHora) {
    const delDia = disponibles.filter((s) => s.date === vista.fecha);
    const despues = delDia.filter((s) => s.minutes > vista.min).sort((a, b) => a.minutes - b.minutes);
    const antes = delDia.filter((s) => s.minutes < vista.min).sort((a, b) => b.minutes - a.minutes);
    const sentido =
      fresco.otraHora === 'despues' || (fresco.otraHora === 'otra' && despues.length) ? 'despues' : fresco.otraHora === 'antes' || antes.length ? 'antes' : 'despues';
    const lista = sentido === 'despues' ? despues : antes;
    if (!lista.length) return await sinOtraFuncion(ctx, vista, sentido, disponibles);
    elegidas = lista;
    ajuste = null;
    relativa = sentido;
    // La franja heredada o la que «temprano» pudo dejar ya no aplica: se pidió
    // otra función relativa a la vista, y avisar «no hay funciones en esa
    // franja» sería hablar de algo que nadie pidió.
    intent.from = null;
    intent.to = null;
    intent.said = { ...intent.said, time: null };
  }

  const asientos = intent.seats ?? 2;
  // El número sólo se nombra si la persona lo dijo: «no tiene lugar para 2» a
  // quien nunca dijo cuántos iban es afirmar algo que no sabemos.
  const paraCuantos = intent.seats != null && asientos > 1 ? ` para ${asientos}` : '';
  const enVentana = (s) =>
    (intent.from == null || s.minutes >= intent.from) && (intent.to == null || s.minutes <= intent.to);

  // Mira las funciones de un día en orden y se queda con la primera que sirve.
  // Una función agotada no sirve de nada: se descarta y se sigue con la
  // siguiente. Antes se ofrecía igual, con botón de comprar y todo.
  const revisarDia = async (lista) => {
    const r = {
      elegida: null,
      mapa: null,
      agotadas: 0,
      // Funciones con butacas libres, pero menos que las personas que van.
      sinLugar: 0,
      falloMapa: null,
      respaldo: null,
    };
    for (const candidata of lista) {
      try {
        const map = await seatMap(candidata.cinemaId, candidata.sessionId);
        // Siempre se buscan hasta tres bloques distintos; que haya dos o uno lo
        // decide la sala, no un umbral inventado.
        const mapa = {
          sala: map.screen,
          libres: map.free,
          total: map.total,
          sugeridas: bestBlocks(map, asientos, 3),
          filas: map.rows.map((f) => ({
            fila: f.label,
            ancho: f.width,
            celdas: Array.from({ length: f.width }, (_, x) => {
              const s = f.seats.find((q) => q.x === x);
              return !s ? null : { n: s.number, id: s.id, libre: s.free, acc: s.accessible };
            }),
          })),
        };
        // Una sala sin lugar para todos no es una opción, aunque Cineplanet no
        // la marque como agotada: a veces devuelve el plano normal con todo
        // ocupado. Se ofreció así una función con cero butacas libres de 112
        // —botón de comprar incluido— a alguien que pedía 6 entradas.
        const lugar = cabida(map, asientos);
        if (lugar === 'llena') {
          if (map.free === 0) r.agotadas += 1;
          else r.sinLugar += 1;
          continue;
        }
        // Una función sin butacas juntas no sirve para el grupo: se guarda por
        // si no hay nada mejor, y se sigue buscando.
        if (lugar === 'sueltas') {
          if (!r.respaldo) r.respaldo = { candidata, mapa };
          continue;
        }
        r.elegida = candidata;
        r.mapa = mapa;
        break;
      } catch (err) {
        if (err instanceof SalaAgotada) {
          r.agotadas += 1;
          continue;
        }
        // Otro fallo del mapa no invalida la función: se ofrece igual y se avisa.
        r.falloMapa = 'no pude cargar el mapa de butacas';
        r.elegida = candidata;
        break;
      }
    }
    return r;
  };

  let dia = await revisarDia(elegidas);
  // Los días enteros donde nada sirvió, para poder nombrarlos. «Está agotada
  // hoy» dicho de una película que hoy ni siquiera tiene funciones era falso.
  const sinLugarEn = [];
  let totalSinLugar = 0;
  let motivoDia = null;
  if (!dia.elegida && !dia.respaldo) {
    // Antes de ofrecer otras películas: lo que pidió puede tener lugar al día
    // siguiente. En una preventa el primer día suele agotarse primero y el
    // resto no; de ahí salió: 5 funciones agotadas el 16 y 28 con lugar desde el 17.
    sinLugarEn.push(elegidas[0].date);
    totalSinLugar += dia.sinLugar;
    const siguientes = [...new Set(disponibles.filter((s) => s.date > elegidas[0].date).map((s) => s.date))].slice(
      0,
      DIAS_SIGUIENTES,
    );
    const tope = Date.now() + PRESUPUESTO_DIAS_MS;
    for (const d of siguientes) {
      // Cortar acá no hace falsa ninguna frase: sólo se nombran los días que se
      // llegaron a revisar.
      if (Date.now() > tope) break;
      const delDia = disponibles.filter((s) => s.date === d);
      const lista = delDia.some(enVentana) ? delDia.filter(enVentana) : delDia;
      const r = await revisarDia(lista);
      if (r.elegida || r.respaldo) {
        motivoDia = `${totalSinLugar > 0 ? `no tiene lugar${paraCuantos}` : 'está agotada'} ${unir(
          sinLugarEn.map((x) => cuandoTexto(x, today)),
        )}`;
        dia = r;
        elegidas = lista;
        ajuste = 'dia-agotado';
        break;
      }
      sinLugarEn.push(d);
      totalSinLugar += r.sinLugar;
    }
  }
  let { elegida, mapa, agotadas, falloMapa, respaldo } = dia;
  let sueltas = false;
  if (!elegida && respaldo) {
    elegida = respaldo.candidata;
    mapa = respaldo.mapa;
    sueltas = true;
  }
  if (!elegida) {
    // Decir sólo "está llena" deja a la persona donde empezó. Lo que pregunta a
    // continuación es siempre lo mismo —«¿y qué película sí tiene lugar?»— así
    // que se responde antes de que lo pregunte.
    const dichos = unir(sinLugarEn.map((x) => cuandoTexto(x, today)));
    const porQue =
      totalSinLugar > 0
        ? `${intent.movie.title} no tiene lugar${paraCuantos} en ${intent.cinema.name} ${dichos}`
        : `${intent.movie.title} está agotada en ${intent.cinema.name} ${dichos}`;
    // Las otras películas se buscan para el día pedido, que puede no ser el que
    // se revisó: se dice, o parecería que el día es el mismo.
    const esteDia = sinLugarEn.length === 1 && sinLugarEn[0] === date;
    const cuandoOtras = sinLugarEn.includes(date) ? '' : ` ${cuandoTexto(date, today)}`;
    const otras = await otrasConLugar(ctx, date, asientos);
    if (otras.length) {
      // Sólo se promete «juntas» si todas lo están. Cada opción dice lo suyo:
      // anunciar butacas juntas y ofrecer una función donde van separados es la
      // misma afirmación falsa que se está arreglando acá.
      const todasJuntas = otras.every((o) => o.lugar === 'juntas');
      return {
        estado: 'cartelera',
        pregunta: `${porQue}. ${
          todasJuntas && paraCuantos ? `Con ${asientos} butacas juntas` : 'Con lugar'
        }${cuandoOtras} sí hay:`,
        opciones: otras.map((o) => ({
          nombre: o.titulo,
          detalle: o.lugar === 'juntas' || asientos === 1 ? o.hora : `${o.hora} · separados`,
          peliculaId: o.id,
        })),
        intent,
        // Se suelta la película —se acaba de decir que no hay lugar— y se
        // conserva todo lo demás: la sede, el día y, sobre todo, cuántos van.
        contexto: recordar({ ...intent, movie: null }),
      };
    }
    return {
      estado: 'sin-cartelera',
      mensaje: otras.sinOtras
        ? `${porQue}, y no hay otras funciones ahí ${esteDia ? 'ese día' : cuandoTexto(date, today)}. ¿Probamos otro día u otro cine?`
        : otras.sePudoMirar
        ? `${porQue}, y ninguna otra película tiene lugar${paraCuantos} ahí ${esteDia ? 'ese día' : cuandoTexto(date, today)}. ¿Probamos otro día u otro cine?`
        : `${porQue}. No pude revisar las butacas de las demás películas: Cineplanet no las está mostrando. ¿Probamos otro día u otro cine?`,
      intent,
      contexto: recordar({ ...intent, movie: null }),
    };
  }

  // Lo heredado del turno anterior se nombra. Rellenar en silencio es lo que
  // hizo que alguien preguntara por una película y recibiera otra sin notarlo.
  const heredado = [];
  if (contexto && !fresco.movie && intent.movie) heredado.push(intent.movie.title);
  if (contexto && !fresco.cinema && intent.cinema) heredado.push(intent.cinema.name);

  // Todo lo que no se pudo usar se nombra. Callarlo es lo que hacía que la
  // respuesta pareciera sorda aunque fuera correcta.
  const noUsado = [];
  if (cedido.length) noUsado.push(`no hay funciones ${cedido.join(' ni ')}`);
  // La franja pedida también se cede a veces, y callarlo deja la respuesta
  // muda: alguien pidió Moana "más de noche" y recibió la misma función de las
  // 15:40 sin explicación. Era cierto —es la única que hay— pero no se dijo.
  const fueraDeFranja =
    (intent.from != null || intent.to != null) &&
    elegida &&
    (elegida.minutes < (intent.from ?? 0) || elegida.minutes > (intent.to ?? 24 * 60));
  if (fueraDeFranja) {
    noUsado.push(
      `no hay funciones ${intent.said?.time ?? 'en esa franja'}${
        disponibles.length === 1 ? ', ésta es la única' : ''
      }`,
    );
  }
  // Cuando Cineplanet no responde se contesta con el último snapshot. Sirve
  // para seguir eligiendo, pero el enlace puede llevar a una página de compra
  // vacía si esa función ya no existe: callarlo es mandar a alguien a una
  // puerta cerrada sin avisar.
  const edad = edadDelCatalogo();
  if (edad != null && edad > 30 * 60_000) {
    noUsado.push(
      `Cineplanet no está respondiendo: esta cartelera es de hace ${Math.round(edad / 60_000)} minutos y puede haber cambiado`,
    );
  }
  if (falloMapa) noUsado.push(falloMapa);
  if (sueltas) noUsado.push(`sólo quedan butacas sueltas, no ${asientos} juntas`);
  if (agotadas) noUsado.push(agotadas === 1 ? 'la anterior estaba agotada' : `${agotadas} funciones antes estaban agotadas`);
  if (fresco.sobrantes.length) noUsado.push(`no entendí «${fresco.sobrantes.join(' ')}»`);

  // Quería hoy y lo que se muestra es de otro día: puede que en otra sede sí
  // quede algo esta misma noche, y eso cambia la decisión. Se dice.
  let hoyEn = null;
  if (elegida.date !== today && (intent.date == null || intent.date === today)) {
    const origen = intent.cinema && Number.isFinite(intent.cinema.lat)
      ? { lat: intent.cinema.lat, lon: intent.cinema.lon }
      : intent.districtCoords;
    const cerca = sedesConFuncionHoy({
      funciones: await funcionesEnElPais(ctx),
      cinemas: ctx.cinemaList,
      origen,
      hoy: today,
      from: intent.from,
      to: intent.to,
      excluir: intent.cinema.id,
    });
    hoyEn = cerca.length ? cerca : null;
  }

  return {
    estado: 'ok',
    ajuste,
    relativa,
    hoyEn,
    noUsado: noUsado.length ? noUsado : null,
    heredado: heredado.length ? heredado : null,
    preferencias: {
      formato: intent.formato?.dice ?? null,
      idioma: intent.idioma?.dice ?? null,
      respetadas: !cedido.length,
    },
    // Se recuerda qué función se mostró: «más tarde» o «otro horario» son
    // relativos a ella. Sin esto devolvían la misma tarjeta.
    contexto: { ...recordar(intent), horaMostrada: elegida.minutes, fechaMostrada: elegida.date },
    // Se pregunta siempre que no lo haya dicho: una entrada o dos cambia por
    // completo qué butacas sirven, y adivinarlo mal se nota recién al pagar.
    preguntarGrupo: intent.seats == null && !!mapa,
    pedido: {
      pelicula: intent.movie.title,
      cine: intent.cinema.name,
      fechaPedida: intent.date ? sayDate(intent.date, today) : null,
      // El día pedido no tiene funciones porque Cineplanet aún no lo publicó, no
      // porque la película no se dé: la web lo dice así.
      sinPublicar:
        !!intent.date &&
        elegida.date !== intent.date &&
        diaSinPublicar(await funcionesPorFecha(), intent.date, today),
      ventana: intent.said.time,
      personas: asientos,
      motivoDia,
    },
    funcion: {
      fecha: elegida.date,
      fechaTexto: sayDate(elegida.date, today),
      hora: elegida.time,
      sala: elegida.screen,
      formatos: elegida.formats,
      idiomas: elegida.languages,
      cine: elegida.cinemaName,
      link: elegida.link,
    },
    otras: elegidas.slice(1, 5).map((s) => ({
      hora: s.time,
      fechaTexto: sayDate(s.date, today),
      sala: s.screen,
      link: s.link,
    })),
    mapa,
  };
}

/**
 * `elige-cine` es exactamente la pregunta «¿en qué ciudad, distrito o sede?».
 * Se marca acá y no en cada regla: así ninguna se olvida, y el turno siguiente
 * puede leer una palabra suelta como lo que es, la respuesta a esa pregunta.
 */
const conLoPreguntado = (r) => {
  if (r?.estado === 'elige-cine' && r.contexto) r.contexto.esperaba = 'lugar';
  return r;
};

/** «1 h 43 min», que es como se dice. */
const duracionTexto = (min) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h ? `${h} h` : ''}${h && m ? ' ' : ''}${m ? `${m} min` : ''}`;
};

/**
 * Responde lo que se preguntó de la película —duración, clasificación, trama—
 * con lo que Cineplanet sí entrega, y dice lo que no. Antes «cuánto dura Coyote
 * vs Acme» sólo preguntaba la ciudad, como si no se hubiera dicho nada. Va en
 * `aparte`: la respuesta principal sigue su camino y esto se dice antes.
 */
function datosDeLaPelicula(pedidos, m) {
  const partes = [];
  const dura = m.runTime > 0 ? duracionTexto(m.runTime) : null;
  if (pedidos.includes('duracion')) {
    partes.push(dura ? `${m.title} dura ${dura}.` : `No tengo la duración de ${m.title}.`);
  }
  if (pedidos.includes('clasificacion')) {
    const mayores = /^\+(\d+)$/.exec(m.rating ?? '');
    partes.push(
      m.rating === 'APT'
        ? `${m.title} es apta para todo público.`
        : mayores
          ? `${m.title} es para mayores de ${mayores[1]} años.`
          : m.rating
            ? `La clasificación de ${m.title} es ${m.rating}.`
            : `No tengo la clasificación de ${m.title}.`,
    );
  }
  if (pedidos.includes('trama')) {
    const sabe = [m.genre ? `es de ${m.genre.toLowerCase()}` : null, dura ? `dura ${dura}` : null].filter(Boolean);
    partes.push(
      `No tengo la sinopsis de ${m.title}: Cineplanet no la entrega.${sabe.length ? ` Sí sé que ${sabe.join(' y ')}.` : ''}`,
    );
  }
  return partes.join(' ');
}

const terminar = (r, ctx) => {
  conLoPreguntado(r);
  const pedidos = ctx.fresco.pideDatos ?? [];
  if (r && pedidos.length && ctx.intent.movie) r.aparte = datosDeLaPelicula(pedidos, ctx.intent.movie);
  return r;
};

/**
 * Resuelve una frase contra la cartelera real.
 * @returns {Promise<object>} respuesta con `estado` y lo necesario para mostrarla
 */
export async function resolve(text, { today = limaToday(), contexto = null, elegido = null } = {}) {
  const [movieList, cinemaList] = await Promise.all([movies(), cinemas()]);
  const fresco = parse(text, { movies: movieList, cinemas: cinemaList, today });

  // Pulsar un botón no es escribir una frase: si la opción traía identificador,
  // ésa es la elección y no se vuelve a interpretar el texto. Sin esto, dos
  // títulos que el intérprete no sabe separar —"…Parte 1" y "…Parte 2"—
  // contestaban «¿cuál de estas?» y pulsar la respuesta repetía la pregunta,
  // para siempre. Es la misma lección que ya se había aprendido con las sedes.
  const fijada = elegido?.peliculaId
    ? (movieList.find((m) => m.id === elegido.peliculaId) ?? null)
    : null;
  if (fijada) {
    const suyas = new Set(tokens(fijada.title));
    Object.assign(fresco, {
      movie: fijada,
      movieConfianza: 'alta',
      movieAlternativas: [],
      movieSugerencias: [],
      // El título ya está explicado: nombrarlo como "no entendí" sería absurdo.
      sobrantes: fresco.sobrantes.filter((w) => !suyas.has(w)),
    });
  }
  const fijadaSede = elegido?.cineId
    ? (cinemaList.find((c) => c.id === elegido.cineId) ?? null)
    : null;
  if (fijadaSede) {
    Object.assign(fresco, { cinema: fijadaSede, cinemaConfianza: 'alta', cinemaOptions: null });
  }

  // Una conversación acumula: "La Odisea" y después "en Barranco" son una sola
  // intención. Lo nuevo pisa lo viejo; lo que no se mencionó, se hereda.
  const previo = contexto
    ? {
        movie: movieList.find((m) => m.id === contexto.movieId) ?? null,
        cinema: cinemaList.find((c) => c.id === contexto.cinemaId) ?? null,
      }
    : null;
  // Lo que la persona contestó a «¿en qué lugar?» y no supimos ubicar. Se anota
  // sobre lo dicho este turno, que es lo que miran las reglas: sirve para dos
  // cosas a la vez —decir que no lo ubicamos, y dejar de tratar esas mismas
  // palabras como si no se hubieran entendido—.
  const lugarContestado = contexto ? lugarQueContesta(text, fresco, contexto) : null;
  if (lugarContestado) {
    Object.assign(fresco, { lugarDesconocido: lugarContestado, sobrantes: [] });
  }
  const intent = contexto
    ? {
        ...fresco,
        movie: fresco.movie ?? previo.movie,
        // Nombrar un distrito nuevo descarta la sede anterior: cambió de idea. Y
        // nombrar un lugar que no conocemos también: alguien con CP Salaverry en
        // la conversación pidió «spiderman en cp costanera» —que no existe— y
        // recibió la cartelera de Salaverry, como si no hubiera dicho nada.
        cinema: fresco.cinema ?? (fresco.district || fresco.cineDesconocido ? null : previo.cinema),
        districtCoords: fresco.districtCoords ?? contexto.coords ?? null,
        date: fresco.date ?? contexto.date ?? null,
        from: fresco.from ?? contexto.from ?? null,
        to: fresco.to ?? contexto.to ?? null,
        seats: fresco.seats ?? contexto.seats ?? null,
        genero: fresco.genero ?? generoPorNombre(contexto.genero) ?? null,
        formato: fresco.formato ?? contexto.formato ?? null,
        idioma: fresco.idioma ?? contexto.idioma ?? null,
      }
    : fresco;

  const ctx = { today, contexto, movieList, cinemaList, fresco, previo, intent, cache: {} };

  for (const regla of REGLAS) {
    if (!(await regla.cuando(ctx))) continue;
    const respuesta = await regla.responde(ctx);
    if (respuesta) return terminar(respuesta, ctx);
  }

  return terminar(await caminoDeCompra(ctx), ctx);
}

/**
 * El orden, en un solo lugar y verificable. Una prueba lo fija, así que
 * reordenar deja de ser un cambio invisible: hay que decirlo en el mismo commit.
 */
export const ORDEN_DE_REGLAS = REGLAS.map((r) => r.nombre);
