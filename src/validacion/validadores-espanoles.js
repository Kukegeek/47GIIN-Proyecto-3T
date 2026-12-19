/**
 * Validadores oficiales españoles y europeos para Tick Tock Trucks (3T)
 * Alcance: Sprints 1, 2 y 3 (Organización, Usuarios/Login y Flota)
 *
 * Incluye:
 *  - DNI (8 dígitos + letra oficial módulo 23)
 *  - NIE (X/Y/Z + 7 dígitos + letra oficial módulo 23)
 *  - CIF español estricto (algoritmo oficial AEAT con verificación de dígito/letra de control)
 *  - Email estricto (@ único, parte local, dominio y extensión TLD válida como .es, .com, etc.)
 *  - Matrícula europea/española DGT (4 dígitos + 3 consonantes válidas sin vocales/Ñ/Q y
 *    control cronológico de serie máxima emitida hasta la fecha, p. ej. MCD válida vs TDS futura)
 */

export const LETRAS_CONTROL_DNI_NIE = 'TRWAGMYFPDXBNJZSQVHLCKE';
export const LETRAS_CONTROL_CIF = 'JABCDEFGHI';

/**
 * Las 20 consonantes oficiales admitidas en matrículas españolas DGT (sistema europeo desde sept. 2000).
 * Excluye explícitamente las 5 vocales (A, E, I, O, U) y las letras Ñ y Q.
 */
export const CONSONANTES_MATRICULA_DGT = 'BCDFGHJKLMNPRSTVWXYZ';

/**
 * Series máximas cronológicas registradas por la DGT por año de referencia.
 * Permite rechazar combinaciones futuras aún no emitidas (p. ej. TDS cuando estamos en serie M/N).
 */
export const SERIE_MAXIMA_DGT_POR_ANIO = Object.freeze({
  2020: 'LLZ',
  2021: 'LVZ',
  2022: 'MDZ',
  2023: 'MMZ',
  2024: 'MXZ',
  2025: 'NHZ',
  2026: 'NNZ',
  2027: 'PBF',
});

/** Serie máxima DGT vigente por defecto para el ejercicio actual (2026) */
export const SERIE_MAXIMA_ACTUAL_DGT = 'NNZ';

/** Lista curada de extensiones TLD válidas para validación de correos corporativos y personales */
export const TLDS_EMAIL_VALIDOS = Object.freeze(new Set([
  'es', 'com', 'net', 'org', 'eu', 'edu', 'gov', 'gob', 'mil', 'int',
  'io', 'info', 'biz', 'co', 'me', 'pro', 'app', 'dev', 'tech', 'cloud',
  'online', 'site', 'store', 'ai', 'tv', 'cc', 'name', 'mobi', 'tel',
  'cat', 'gal', 'eus',
  'pt', 'fr', 'de', 'it', 'uk', 'nl', 'be', 'ch', 'at', 'ie', 'pl',
  'se', 'no', 'dk', 'fi', 'cz', 'ro', 'gr', 'hu', 'sk', 'si', 'hr',
  'us', 'ca', 'mx', 'ar', 'cl', 'br', 'uy', 'pe', 'ec', 've', 'cr',
  'au', 'nz', 'jp', 'cn', 'kr', 'in', 'ma',
]));

/**
 * Valida un DNI español (8 dígitos + letra de control oficial módulo 23).
 * @param {string} valor
 */
export function validarDNI(valor) {
  if (typeof valor !== 'string' || !valor.trim()) {
    return { valido: false, tipo: 'DNI', normalizado: null, error: 'El DNI es obligatorio.' };
  }
  const norm = valor.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (!/^\d{8}[A-Z]$/.test(norm)) {
    return {
      valido: false,
      tipo: 'DNI',
      normalizado: norm,
      error: 'Formato de DNI inválido: debe tener 8 números seguidos de 1 letra (ej. 12345678Z).',
    };
  }
  const numero = Number.parseInt(norm.slice(0, 8), 10);
  const letraRecibida = norm.charAt(8);
  const letraEsperada = LETRAS_CONTROL_DNI_NIE.charAt(numero % 23);

  if (letraRecibida !== letraEsperada) {
    return {
      valido: false,
      tipo: 'DNI',
      normalizado: norm,
      letraEsperada,
      letraRecibida,
      error: `La letra de control del DNI "${norm}" es incorrecta (debería ser "${letraEsperada}").`,
    };
  }
  return { valido: true, tipo: 'DNI', normalizado: norm, letraEsperada, error: null };
}

/**
 * Valida un NIE español (X/Y/Z + 7 dígitos + letra de control oficial módulo 23).
 * @param {string} valor
 */
export function validarNIE(valor) {
  if (typeof valor !== 'string' || !valor.trim()) {
    return { valido: false, tipo: 'NIE', normalizado: null, error: 'El NIE es obligatorio.' };
  }
  const norm = valor.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (!/^[XYZ]\d{7}[A-Z]$/.test(norm)) {
    return {
      valido: false,
      tipo: 'NIE',
      normalizado: norm,
      error: 'Formato de NIE inválido: debe comenzar por X, Y o Z seguido de 7 dígitos y 1 letra (ej. X1234567L).',
    };
  }
  const mapaPrefijo = { X: '0', Y: '1', Z: '2' };
  const numero = Number.parseInt(mapaPrefijo[norm.charAt(0)] + norm.slice(1, 8), 10);
  const letraRecibida = norm.charAt(8);
  const letraEsperada = LETRAS_CONTROL_DNI_NIE.charAt(numero % 23);

  if (letraRecibida !== letraEsperada) {
    return {
      valido: false,
      tipo: 'NIE',
      normalizado: norm,
      letraEsperada,
      letraRecibida,
      error: `La letra de control del NIE "${norm}" es incorrecta (debería ser "${letraEsperada}").`,
    };
  }
  return { valido: true, tipo: 'NIE', normalizado: norm, letraEsperada, error: null };
}

/**
 * Valida un CIF español mediante el algoritmo oficial de la AEAT (letra entidad + 7 dígitos + control).
 * @param {string} valor
 */
export function validarCIFEstricto(valor) {
  if (typeof valor !== 'string' || !valor.trim()) {
    return { valido: false, tipo: 'CIF', normalizado: null, error: 'El CIF es obligatorio.' };
  }
  const norm = valor.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (!/^[ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]$/.test(norm)) {
    return {
      valido: false,
      tipo: 'CIF',
      normalizado: norm,
      error: 'Formato de CIF inválido: letra de entidad válida (A-H, J, N, P-S, U-W) + 7 dígitos + carácter de control (ej. B12345674).',
    };
  }

  const tipoEntidad = norm.charAt(0);
  const digitos = norm.slice(1, 8);
  const controlRecibido = norm.charAt(8);

  let sumaPares = 0;
  let sumaImpares = 0;
  for (let i = 0; i < 7; i++) {
    const d = Number.parseInt(digitos.charAt(i), 10);
    if (i % 2 === 1) {
      // Posiciones pares (2ª, 4ª, 6ª)
      sumaPares += d;
    } else {
      // Posiciones impares (1ª, 3ª, 5ª, 7ª): multiplicar por 2 y sumar dígitos
      const doble = d * 2;
      sumaImpares += Math.floor(doble / 10) + (doble % 10);
    }
  }

  const total = sumaPares + sumaImpares;
  const unidad = total % 10;
  const digitoControl = unidad === 0 ? 0 : 10 - unidad;
  const letraControl = LETRAS_CONTROL_CIF.charAt(digitoControl);

  const soloNumero = 'ABEH'.includes(tipoEntidad);
  const soloLetra = 'KPQRSNW'.includes(tipoEntidad);

  let valido = false;
  let controlEsperado = `${digitoControl} o ${letraControl}`;
  if (soloNumero) {
    valido = controlRecibido === String(digitoControl);
    controlEsperado = String(digitoControl);
  } else if (soloLetra) {
    valido = controlRecibido === letraControl;
    controlEsperado = letraControl;
  } else {
    valido = controlRecibido === String(digitoControl) || controlRecibido === letraControl;
  }

  if (!valido) {
    return {
      valido: false,
      tipo: 'CIF',
      normalizado: norm,
      controlEsperado,
      controlRecibido,
      error: `El dígito/letra de control del CIF "${norm}" no es válido (esperado "${controlEsperado}").`,
    };
  }

  return { valido: true, tipo: 'CIF', normalizado: norm, controlEsperado, error: null };
}

/**
 * Valida de forma unificada cualquier documento fiscal español (DNI, NIE o CIF) con verificación de control.
 * @param {string} valor
 * @param {{ tiposPermitidos?: Array<'DNI'|'NIE'|'CIF'> }} [opciones]
 */
export function validarDniNieCif(valor, opciones = {}) {
  const tiposPermitidos = opciones.tiposPermitidos || ['DNI', 'NIE', 'CIF'];
  if (typeof valor !== 'string' || !valor.trim()) {
    return {
      valido: false,
      tipo: null,
      normalizado: null,
      error: `El documento (${tiposPermitidos.join('/')}) es obligatorio.`,
    };
  }
  const norm = valor.trim().toUpperCase().replace(/[\s-]+/g, '');
  let res;
  if (/^\d/.test(norm)) {
    res = validarDNI(norm);
  } else if (/^[XYZ]/.test(norm)) {
    res = validarNIE(norm);
  } else if (/^[ABCDEFGHJNPQRSUVW]/.test(norm)) {
    res = validarCIFEstricto(norm);
  } else {
    return {
      valido: false,
      tipo: null,
      normalizado: norm,
      error: `El identificador "${norm}" no corresponde a un formato válido de ${tiposPermitidos.join('/')}.`,
    };
  }

  if (res.valido && !tiposPermitidos.includes(res.tipo)) {
    return {
      valido: false,
      tipo: res.tipo,
      normalizado: res.normalizado,
      error: `Se requiere un documento de tipo ${tiposPermitidos.join(' o ')}, pero se introdujo un ${res.tipo}.`,
    };
  }
  return res;
}

/**
 * Valida un correo electrónico comprobando estructura, arroba única, dominio y extensión TLD real (.es, .com, etc.).
 * @param {string} email
 */
export function validarEmailEstricto(email) {
  if (typeof email !== 'string' || !email.trim()) {
    return { valido: false, normalizado: null, error: 'El correo electrónico es obligatorio.' };
  }
  const norm = email.trim().toLowerCase();

  if (/\s/.test(norm)) {
    return { valido: false, normalizado: norm, error: 'El correo electrónico no puede contener espacios.' };
  }

  const partes = norm.split('@');
  if (partes.length === 1) {
    return { valido: false, normalizado: norm, error: 'El correo electrónico debe contener el símbolo "@".' };
  }
  if (partes.length > 2) {
    return { valido: false, normalizado: norm, error: 'El correo electrónico solo puede contener un símbolo "@".' };
  }

  const [local, dominio] = partes;
  if (!local || local.length > 64 || !/^[a-z0-9._%+-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return {
      valido: false,
      normalizado: norm,
      error: 'La parte local del correo electrónico (antes de "@") no tiene un formato válido.',
    };
  }

  if (!dominio || !dominio.includes('.')) {
    return {
      valido: false,
      normalizado: norm,
      error: 'El dominio del correo electrónico debe incluir una extensión (ej. .es, .com, .org).',
    };
  }

  const etiquetas = dominio.split('.');
  if (etiquetas.some((et) => !et || et.length > 63 || !/^[a-z0-9-]+$/.test(et) || et.startsWith('-') || et.endsWith('-'))) {
    return {
      valido: false,
      normalizado: norm,
      error: 'El dominio del correo electrónico contiene caracteres o puntos inválidos.',
    };
  }

  const tld = etiquetas[etiquetas.length - 1];
  if (!/^[a-z]{2,12}$/.test(tld)) {
    return {
      valido: false,
      normalizado: norm,
      error: `La extensión ".${tld}" no es válida; debe ser una extensión alfabética como .es, .com o .net.`,
    };
  }

  if (!TLDS_EMAIL_VALIDOS.has(tld)) {
    return {
      valido: false,
      normalizado: norm,
      error: `La extensión ".${tld}" no está reconocida como extensión válida (.es, .com, .org, .net, .eu, etc.).`,
    };
  }

  return { valido: true, normalizado: norm, dominio, tld, error: null };
}

/**
 * Valida una contraseña segura según política de complejidad:
 *  - Mínimo 8 caracteres
 *  - Al menos 1 letra mayúscula (A-Z)
 *  - Al menos 1 letra minúscula (a-z)
 *  - Al menos 1 dígito numérico (0-9)
 *  - Al menos 1 carácter especial (!@#$%^&*...)
 * @param {string} password
 */
export function validarPasswordSegura(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return {
      valido: false,
      requisitos: {
        longitudMinima: false,
        mayuscula: false,
        minuscula: false,
        numero: false,
        especial: false,
      },
      faltantes: ['mínimo 8 caracteres', 'una mayúscula', 'una minúscula', 'un número', 'un carácter especial'],
      error: 'La contraseña es obligatoria (mínimo 8 caracteres con mayúscula, minúscula, número y carácter especial).',
    };
  }

  const requisitos = {
    longitudMinima: password.length >= 8,
    mayuscula: /[A-ZÁÉÍÓÚÜÑ]/.test(password),
    minuscula: /[a-záéíóúüñ]/.test(password),
    numero: /\d/.test(password),
    especial: /[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9\s]/.test(password),
  };

  const faltantes = [];
  if (!requisitos.longitudMinima) faltantes.push('mínimo 8 caracteres');
  if (!requisitos.mayuscula) faltantes.push('una mayúscula');
  if (!requisitos.minuscula) faltantes.push('una minúscula');
  if (!requisitos.numero) faltantes.push('un número');
  if (!requisitos.especial) faltantes.push('un carácter especial');

  if (faltantes.length > 0) {
    return {
      valido: false,
      requisitos,
      faltantes,
      error: `Contraseña insegura: debe incluir ${faltantes.join(', ')}.`,
    };
  }

  return {
    valido: true,
    requisitos,
    faltantes: [],
    error: null,
  };
}

/**
 * Convierte una serie de 3 consonantes DGT (de BBB a ZZZ) a su índice cronológico entero en base 20.
 * Devuelve -1 si contiene algún carácter prohibido (vocales A/E/I/O/U, Ñ, Q, etc.).
 * @param {string} letras3
 * @returns {number}
 */
export function indiceSerieMatriculaDGT(letras3) {
  if (typeof letras3 !== 'string' || letras3.length !== 3) return -1;
  const up = letras3.toUpperCase();
  let idx = 0;
  for (let i = 0; i < 3; i++) {
    const pos = CONSONANTES_MATRICULA_DGT.indexOf(up.charAt(i));
    if (pos < 0) return -1;
    idx = idx * 20 + pos;
  }
  return idx;
}

/**
 * Obtiene la serie máxima DGT estimada para un año dado (por defecto 2026 -> NNZ).
 * @param {number} [anio]
 * @returns {string}
 */
export function obtenerSerieMaximaDGT(anio = new Date().getFullYear()) {
  if (SERIE_MAXIMA_DGT_POR_ANIO[anio]) return SERIE_MAXIMA_DGT_POR_ANIO[anio];
  if (anio < 2020) return 'LLZ';
  return SERIE_MAXIMA_ACTUAL_DGT;
}

/**
 * Valida una matrícula europea/española de camión (4 números + 3 letras DGT) o remolque (R + 4 números + 3 letras).
 *
 * Reglas comprobadas:
 *  1. Exactamente 4 dígitos (0000-9999) + 3 letras (o prefijo 'R' en remolques).
 *  2. Solo consonantes autorizadas por la DGT: B,C,D,F,G,H,J,K,L,M,N,P,R,S,T,V,W,X,Y,Z (sin vocales A,E,I,O,U ni Ñ,Q).
 *  3. Control cronológico frente a la serie máxima registrada hasta la fecha (ej. MCD válida, TDS rechazada por futura).
 *
 * @param {string} matricula
 * @param {{ tipo?: 'TRACTORA'|'REMOLQUE', serieMaxima?: string }} [opciones]
 */
export function validarMatriculaEuropeaES(matricula, opciones = {}) {
  const tipo = (opciones.tipo || 'TRACTORA').toUpperCase();
  const serieMaxima = (opciones.serieMaxima || SERIE_MAXIMA_ACTUAL_DGT).toUpperCase();

  if (typeof matricula !== 'string' || !matricula.trim()) {
    return {
      valido: false,
      tipo,
      normalizado: null,
      error: 'La matrícula es obligatoria.',
    };
  }

  const compacta = matricula.trim().toUpperCase().replace(/[\s-]+/g, '');
  let prefijo = '';
  let cuerpo = compacta;

  if (tipo === 'REMOLQUE' && compacta.startsWith('R') && compacta.length === 8) {
    prefijo = 'R';
    cuerpo = compacta.slice(1);
  }

  const match = /^(\d{4})([A-ZÑ]{3})$/.exec(cuerpo);
  if (!match) {
    const ejemplo = tipo === 'REMOLQUE' ? 'R-1234-BCD o 1234-BCD' : '1234-MCD';
    return {
      valido: false,
      tipo,
      normalizado: compacta,
      error: `Formato de matrícula europea inválido: se esperan 4 números y 3 letras (ej. ${ejemplo}).`,
    };
  }

  const [, numeros, letras] = match;

  // Comprobar que las 3 letras pertenecen al conjunto oficial de 20 consonantes DGT
  const letrasInvalidas = [];
  for (const ch of letras) {
    if (!CONSONANTES_MATRICULA_DGT.includes(ch)) {
      letrasInvalidas.push(ch);
    }
  }
  if (letrasInvalidas.length > 0) {
    const unicas = [...new Set(letrasInvalidas)].join(', ');
    return {
      valido: false,
      tipo,
      normalizado: prefijo ? `${prefijo}-${numeros}-${letras}` : `${numeros}-${letras}`,
      numeros,
      letras,
      error: `La matrícula "${numeros}-${letras}" contiene letras no admitidas por la DGT (${unicas}). No se permiten vocales (A, E, I, O, U) ni Ñ ni Q.`,
    };
  }

  // Comprobar secuencia cronológica: rechazar series futuras aún no emitidas
  const indice = indiceSerieMatriculaDGT(letras);
  const indiceMax = indiceSerieMatriculaDGT(serieMaxima);
  if (indiceMax >= 0 && indice > indiceMax) {
    return {
      valido: false,
      tipo,
      normalizado: prefijo ? `${prefijo}-${numeros}-${letras}` : `${numeros}-${letras}`,
      numeros,
      letras,
      indiceSerie: indice,
      serieMaxima,
      error: `La serie "${letras}" aún no ha sido emitida ni registrada en la DGT (máxima serie actual admitida: ${serieMaxima}).`,
    };
  }

  const normalizado = prefijo ? `${prefijo}-${numeros}-${letras}` : `${numeros}-${letras}`;
  return {
    valido: true,
    tipo,
    normalizado,
    numeros,
    letras,
    indiceSerie: indice,
    serieMaxima,
    error: null,
  };
}

/**
 * Devuelve el número máximo de días reales de un mes dado (tiene en cuenta años bisiestos).
 * @param {number} anio
 * @param {number} mes (1-12)
 * @returns {number}
 */
export function diasMaximosMes(anio, mes) {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/**
 * Valida y ajusta una fecha de calendario (YYYY-MM-DD o DD/MM/YYYY) al día máximo real del mes.
 * Ejemplos:
 *  - "2026-02-31" -> "2026-02-28" (ajustada: true)
 *  - "2028-02-31" -> "2028-02-29" (bisiesto, ajustada: true)
 *  - "2026-06-31" -> "2026-06-30" (ajustada: true)
 * @param {string} valor
 */
export function ajustarFechaValida(valor) {
  if (typeof valor !== 'string' || !valor.trim()) {
    return { valido: false, ajustada: false, normalizado: null, maxDias: null, error: 'La fecha es obligatoria.' };
  }
  const s = valor.trim();
  let y, m, d;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else {
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (!match) {
      return { valido: false, ajustada: false, normalizado: s, maxDias: null, error: 'Formato de fecha inválido (use AAAA-MM-DD o DD/MM/AAAA).' };
    }
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  }

  if (m < 1 || m > 12) {
    return { valido: false, ajustada: false, normalizado: s, maxDias: null, error: `Mes inválido: ${m}.` };
  }

  const maxDias = diasMaximosMes(y, m);
  let ajustada = false;
  let dFinal = d;
  if (d < 1) {
    dFinal = 1;
    ajustada = true;
  } else if (d > maxDias) {
    dFinal = maxDias;
    ajustada = true;
  }

  const normalizado = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(dFinal).padStart(2, '0')}`;
  return {
    valido: true,
    ajustada,
    normalizado,
    maxDias,
    diaOriginal: d,
    diaFinal: dFinal,
    error: null,
  };
}
