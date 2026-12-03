import fc from 'fast-check';
import type { JWTPayload } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorize } from './authorize.ts';
import {
  AHORA_MS,
  AHORA_S,
  AUDIENCIA,
  EMISOR,
  TOKEN_GITHUB_CANARIO,
  claimsValidos,
  conSegmento,
  crearParDeClaves,
  entorno,
  firmar,
  type ParDeClaves,
} from './ayudas-de-prueba.ts';
import type { FetchInyectable } from './github.ts';
import { RUTA_RECARGA, manejar, type Env } from './index.ts';
import { importarClavePublica, type ConfigJwt } from './jwt.ts';

// Feature: teletexto-2-0, Property 26: Autorización de escritura
// Validates: Requirements 15.3, 15.10
//
// Propiedad: para cualquier combinación de credencial (ausente, mal formada, de otra clave, alterada, con otro algoritmo,
// expirada, con claims inválidos) y de rol, la escritura se permite solo si el token es auténtico, vigente y trae el rol exactamente
// "admin". Una credencial no auténtica recibe siempre 401 y nunca 403. Una credencial auténtica y vigente con otro rol recibe 403.
// En cualquier rechazo no se llama a GitHub (el contenido queda sin cambios) y se escribe una sola línea de registro.
//
// Cómo está escrita (tarea 14.3):
//   - El oráculo es una tabla de decisión que se calcula con los factores con los que se GENERÓ cada caso (forma, firma, vigencia,
//     claims y rol). No llama a `authorize` ni a `verificarToken` ni repite su lógica. Las únicas ayudas de producción que se
//     ejecutan son las que se prueban (`authorize`, `manejar`) y `importarClavePublica` para armar la configuración.
//   - La decodificación base64url, la codificación de tokens falsos y la fecha UTC esperada son implementaciones propias de esta
//     prueba, independientes del código de producción.
//   - Las claves se generan en la ejecución (ES256 efímeras, en memoria). No hay claves privadas, tokens ni secretos escritos aquí.
//     El único valor con forma de secreto es `TOKEN_GITHUB_CANARIO`, que es ficticio.
//   - Las semillas de fast-check son fijas. Se pueden cambiar con la variable de entorno `FC_SEED` para explorar otros casos.
//   - Las decisiones de política (ES256, `iss` y `aud` exactos, 15 minutos, `nbf`, esquema Bearer, tamaño, 405, 404, 503) están en
//     el último bloque como caracterizaciones: describen lo que hace hoy el Worker y no forman parte de la propiedad.

const SEMILLA_ENTORNO = Number.parseInt(process.env['FC_SEED'] ?? '', 10);
const SEMILLA_BASE = Number.isInteger(SEMILLA_ENTORNO) ? SEMILLA_ENTORNO : 26_140_300;
const semilla = (k: number): number => SEMILLA_BASE + k;

const ORIGEN = 'https://worker-de-prueba.example';
const URL_GITHUB = 'https://api.github.com/repos/propietario-de-prueba/repositorio-de-prueba/actions/workflows/flujo-de-prueba.yml/dispatches';
const NO_DISPONIBLE = 'No disponible';
/** Lista cerrada de motivos que el Worker puede escribir en el registro (Requisito 15.10). */
const MOTIVOS_CERRADOS: readonly string[] = [
  'sin_credencial',
  'esquema_invalido',
  'token_demasiado_grande',
  'token_malformado',
  'algoritmo_no_permitido',
  'firma_invalida',
  'expirado',
  'aun_no_valido',
  'claims_invalidos',
  'rol_insuficiente',
];
const METODOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

// ---------------------------------------------------------------------------------------------------------------------------
// Claves y configuraciones
// ---------------------------------------------------------------------------------------------------------------------------

let pares: readonly ParDeClaves[];
function par(indice: number): ParDeClaves {
  const encontrado = pares[indice];
  if (encontrado === undefined) throw new Error(`No existe el par de claves ${indice}`);
  return encontrado;
}
async function configDe(p: ParDeClaves, cambios: { emisor?: string; audiencia?: string } = {}): Promise<ConfigJwt> {
  const clave = await importarClavePublica(p.jwkPublico);
  if (clave === undefined) throw new Error('La clave de prueba no se pudo importar');
  return { clave, emisor: cambios.emisor ?? EMISOR, audiencia: cambios.audiencia ?? AUDIENCIA };
}
beforeAll(async () => {
  pares = await Promise.all([crearParDeClaves(), crearParDeClaves(), crearParDeClaves()]);
});

// ---------------------------------------------------------------------------------------------------------------------------
// Ayudas propias de la prueba (independientes del código de producción)
// ---------------------------------------------------------------------------------------------------------------------------

const ALFABETO_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Bytes (en hexadecimal) que representa un segmento base64url, o `null` si la longitud o los caracteres no son válidos. */
function decodificarBase64Url(texto: string): string | null {
  if (texto.length % 4 === 1) return null;
  let acumulado = 0;
  let bits = 0;
  const bytes: string[] = [];
  for (const caracter of texto) {
    const valor = ALFABETO_B64.indexOf(caracter);
    if (valor < 0) return null;
    acumulado = (acumulado << 6) | valor;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(((acumulado >> bits) & 0xff).toString(16).padStart(2, '0'));
      acumulado &= (1 << bits) - 1;
    }
  }
  return bytes.join('');
}
const codificarBase64Url = (texto: string): string => Buffer.from(texto, 'utf8').toString('base64url');
/** Huella de lo que dicen los segmentos de un token: bytes decodificados, o el texto con `!` si no se puede decodificar. */
const huellaDecodificada = (token: string): string => token.split('.').map((s) => decodificarBase64Url(s) ?? `!${s}`).join('|');

const dosDigitos = (n: number): string => String(n).padStart(2, '0');
/** `AAAA-MM-DDTHH:mm:ssZ` en UTC con aritmética propia de calendario (algoritmo de días civiles). Los milisegundos se descartan. */
function fechaUtcEsperada(ms: number): string {
  const segundos = Math.floor(ms / 1000);
  const dias = Math.floor(segundos / 86_400);
  const resto = segundos - dias * 86_400;
  const z = dias + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const dia = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mes = mp < 10 ? mp + 3 : mp - 9;
  const anio = yoe + era * 400 + (mes <= 2 ? 1 : 0);
  const hh = Math.floor(resto / 3600);
  const mm = Math.floor((resto % 3600) / 60);
  const ss = resto % 60;
  return `${anio}-${dosDigitos(mes)}-${dosDigitos(dia)}T${dosDigitos(hh)}:${dosDigitos(mm)}:${dosDigitos(ss)}Z`;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Factores de generación y oráculo
// ---------------------------------------------------------------------------------------------------------------------------

type Forma =
  | 'ok'
  | 'ausente'
  | 'vacia'
  | 'tokenSolo'
  | 'basic'
  | 'dobleEspacio'
  | 'espacioFinal'
  | 'espacioInicial'
  | 'sinEspacio'
  | 'gigante'
  | 'bearerVacio'
  | 'malformado';
type Firma = 'valida' | 'otraClave' | 'alterada' | 'hs256' | 'none' | 'algOtro';
type Vigencia = 'vigente' | 'expirada';
type TipoClaims = 'validos' | 'issOtro' | 'audOtra' | 'sinExp' | 'sinIat' | 'vidaLarga' | 'iatFuturo';

interface Escenario {
  readonly forma: Forma;
  readonly firma: Firma;
  readonly vigencia: Vigencia;
  readonly claims: TipoClaims;
  /** Valor del claim `rol`. `undefined` significa que el claim no está en el token. */
  readonly rol: unknown;
  readonly vida: number;
  readonly edad: number;
  readonly desfase: number;
  /** Si es verdadero, el instante de expiración queda a 1 a 3 s del reloj (justo antes o justo después). */
  readonly borde: boolean;
  readonly cerca: number;
}

function ponderado<T>(opciones: ReadonlyArray<readonly [T, number]>): fc.Arbitrary<T> {
  const [primera, ...otras] = opciones.map(([valor, weight]) => ({ weight, arbitrary: fc.constant(valor) }));
  if (primera === undefined) throw new Error('Se necesita al menos una opción');
  return fc.oneof(primera, ...otras);
}

const ROLES_HOSTILES: readonly unknown[] = [
  'Admin',
  'ADMIN',
  ' admin',
  'admin ',
  'admin\n',
  '\tadmin',
  'admin\u0000',
  'admin\u200b',
  '\u0430dmin',
  'administrator',
  'superadmin',
  'root',
  'usuario',
  'editor',
  'admin,usuario',
  'admin usuario',
  '',
  ['admin'],
  [],
  ['usuario', 'admin'],
  {},
  { admin: true },
  { rol: 'admin' },
  true,
  false,
  0,
  1,
  null,
];
/** Cualquier valor de `rol` que NO es la cadena exacta "admin". Incluye `undefined` (claim ausente). */
const arbRolNoAdmin: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...ROLES_HOSTILES) },
  { weight: 2, arbitrary: fc.string({ maxLength: 12 }).filter((texto) => texto !== 'admin') },
  { weight: 1, arbitrary: fc.integer() },
  { weight: 1, arbitrary: fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.constant(undefined) },
);
const arbRol: fc.Arbitrary<unknown> = fc.oneof({ weight: 5, arbitrary: fc.constant('admin') }, { weight: 5, arbitrary: arbRolNoAdmin });

const arbEscenario: fc.Arbitrary<Escenario> = fc.record({
  forma: ponderado<Forma>([
    ['ok', 20],
    ['ausente', 1],
    ['vacia', 1],
    ['tokenSolo', 1],
    ['basic', 1],
    ['dobleEspacio', 1],
    ['espacioFinal', 1],
    ['espacioInicial', 1],
    ['sinEspacio', 1],
    ['gigante', 1],
    ['bearerVacio', 1],
    ['malformado', 1],
  ]),
  firma: ponderado<Firma>([
    ['valida', 10],
    ['otraClave', 1],
    ['alterada', 2],
    ['hs256', 1],
    ['none', 1],
    ['algOtro', 1],
  ]),
  vigencia: ponderado<Vigencia>([
    ['vigente', 2],
    ['expirada', 1],
  ]),
  claims: ponderado<TipoClaims>([
    ['validos', 12],
    ['issOtro', 1],
    ['audOtra', 1],
    ['sinExp', 1],
    ['sinIat', 1],
    ['vidaLarga', 1],
    ['iatFuturo', 1],
  ]),
  rol: arbRol,
  vida: fc.integer({ min: 60, max: 900 }),
  edad: fc.integer({ min: 0, max: 10_000 }),
  desfase: fc.integer({ min: 0, max: 100_000 }),
  borde: fc.boolean(),
  cerca: fc.integer({ min: 1, max: 3 }),
});
/** Desplazamiento del reloj respecto de `AHORA_MS`, con milisegundos, para no depender de un instante único. */
const arbDesplazamientoMs = fc.integer({ min: 0, max: 31_536_000_999 });

type Decision = { readonly permitido: true } | { readonly permitido: false; readonly estado: 401 | 403 };

/** Oráculo: tabla de decisión calculada solo con los factores de generación. */
function esperadoDe(e: Escenario): Decision {
  const autentico = e.forma === 'ok' && e.firma === 'valida' && e.vigencia === 'vigente' && e.claims === 'validos';
  if (!autentico) return { permitido: false, estado: 401 };
  if (typeof e.rol === 'string' && e.rol === 'admin') return { permitido: true };
  return { permitido: false, estado: 403 };
}

/** Claims según los factores. Con `vigente`, `exp - ahora` es de 1 s o más. Con `expirada`, `exp` es de 1 s o más en el pasado. */
function claimsDe(e: Escenario, ahoraS: number): JWTPayload {
  const vida = e.claims === 'vidaLarga' ? 901 + e.vida : e.vida;
  // Edad del token (ahora - iat). Vigente: menor que la vida, a `cerca` segundos de vencer en el borde. Expirada: mayor que la vida.
  const edadVigente = e.borde ? vida - e.cerca : e.edad % vida;
  const edadExpirada = vida + (e.borde ? e.cerca : 1 + e.edad);
  const iat = e.claims === 'iatFuturo' ? ahoraS + 1 + e.desfase : ahoraS - (e.vigencia === 'vigente' ? edadVigente : edadExpirada);
  const claims: JWTPayload = { iss: EMISOR, aud: AUDIENCIA, iat, exp: iat + vida };
  if (e.claims === 'issOtro') claims.iss = 'otro-emisor';
  if (e.claims === 'audOtra') claims.aud = 'otra-audiencia';
  if (e.claims === 'sinExp') delete claims.exp;
  if (e.claims === 'sinIat') delete claims.iat;
  if (e.rol !== undefined) claims['rol'] = e.rol;
  return claims;
}

const FIRMA_FALSA = 'AAAAAAAAAAAAAAAA';
/** Token según los factores de firma y claims. `principal` es la clave configurada y `otra` es una clave ajena. */
async function construirToken(e: Escenario, ahoraS: number, principal: ParDeClaves, otra: ParDeClaves): Promise<string> {
  const claims = claimsDe(e, ahoraS);
  switch (e.firma) {
    case 'valida':
      return firmar(principal.privada, claims);
    case 'otraClave':
      return firmar(otra.privada, claims);
    case 'alterada': {
      // La firma es de un token con otro rol. El payload se reemplaza por el que pide el caso: la firma ya no corresponde.
      const original = await firmar(principal.privada, { ...claims, rol: 'rol-firmado-original' });
      return conSegmento(original, 1, codificarBase64Url(JSON.stringify(claims)));
    }
    case 'hs256':
      // Confusión de algoritmo: se firma con HMAC usando como secreto el texto de la clave pública.
      return firmar(new TextEncoder().encode(principal.jwkPublico), claims, { alg: 'HS256' });
    case 'none':
      return `${codificarBase64Url('{"alg":"none","typ":"JWT"}')}.${codificarBase64Url(JSON.stringify(claims))}.${FIRMA_FALSA}`;
    case 'algOtro':
      return `${codificarBase64Url('{"alg":"RS256","typ":"JWT"}')}.${codificarBase64Url(JSON.stringify(claims))}.${FIRMA_FALSA}`;
  }
}

/** Valor de la cabecera `Authorization` según la forma. `null` significa que la cabecera no se envía. */
function cabeceraDe(forma: Forma, token: string): string | null {
  switch (forma) {
    case 'ok':
      return `Bearer ${token}`;
    case 'ausente':
      return null;
    case 'vacia':
      return '';
    case 'tokenSolo':
      return token;
    case 'basic':
      return `Basic ${token}`;
    case 'dobleEspacio':
      return `Bearer  ${token}`;
    case 'espacioFinal':
      return `Bearer ${token} `;
    case 'espacioInicial':
      return ` Bearer ${token}`;
    case 'sinEspacio':
      return `Bearer${token}`;
    case 'gigante':
      return `Bearer ${token}${'A'.repeat(2100)}`;
    case 'bearerVacio':
      return 'Bearer ';
    case 'malformado':
      return 'Bearer a.b';
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// 2. Propiedad sobre authorize
// ---------------------------------------------------------------------------------------------------------------------------

describe('Property 26: autorización de escritura (authorize)', () => {
  it(
    'combinaciones de forma, firma, vigencia, claims y rol: 401 si no es auténtica, 403 si es auténtica con otro rol, permitido solo con "admin"',
    async () => {
      const conteo = { permitido: 0, e401: 0, e403: 0, escalada: 0 };
      const motivos = new Set<string>();
      await fc.assert(
        fc.asyncProperty(arbEscenario, arbDesplazamientoMs, async (e, desplazamiento) => {
          const ahoraMs = AHORA_MS + desplazamiento;
          const token = await construirToken(e, Math.floor(ahoraMs / 1000), par(0), par(1));
          const resultado = await authorize(cabeceraDe(e.forma, token), await configDe(par(0)), ahoraMs);
          const esperado = esperadoDe(e);
          expect(resultado.permitido).toBe(esperado.permitido);
          if (esperado.permitido) {
            conteo.permitido += 1;
          } else {
            expect(resultado.permitido).toBe(false);
            if (!resultado.permitido) {
              expect(resultado.estado).toBe(esperado.estado);
              motivos.add(resultado.motivo);
            }
            if (esperado.estado === 401) conteo.e401 += 1;
            else conteo.e403 += 1;
            // Intento de escalada: pide rol admin sin ser auténtico. Debe ser 401, nunca 403 ni permitido.
            if (e.rol === 'admin' && esperado.estado === 401) conteo.escalada += 1;
          }
        }),
        { numRuns: 200, seed: semilla(1) },
      );
      // La generación debe cubrir las tres salidas y los intentos de escalada. Si no, la propiedad no probaría nada.
      expect(conteo.permitido).toBeGreaterThanOrEqual(5);
      expect(conteo.e403).toBeGreaterThanOrEqual(5);
      expect(conteo.e401).toBeGreaterThanOrEqual(50);
      expect(conteo.escalada).toBeGreaterThanOrEqual(20);
      // Todo motivo escrito pertenece a la lista cerrada.
      for (const motivo of motivos) expect(MOTIVOS_CERRADOS).toContain(motivo);
    },
    60_000,
  );

  it('cada factor por separado: solo el caso auténtico, vigente y con rol "admin" exacto se permite (barrido completo de factores débiles)', async () => {
    // Barrido determinista: un factor fallido a la vez, con todo lo demás correcto y rol admin. Ninguno puede obtener "permitido".
    const base: Escenario = { forma: 'ok', firma: 'valida', vigencia: 'vigente', claims: 'validos', rol: 'admin', vida: 600, edad: 10, desfase: 5, borde: false, cerca: 1 };
    const variantes: Escenario[] = [
      ...(['ausente', 'vacia', 'tokenSolo', 'basic', 'dobleEspacio', 'espacioFinal', 'espacioInicial', 'sinEspacio', 'gigante', 'bearerVacio', 'malformado'] as const).map(
        (forma) => ({ ...base, forma }),
      ),
      ...(['otraClave', 'alterada', 'hs256', 'none', 'algOtro'] as const).map((firma) => ({ ...base, firma })),
      { ...base, vigencia: 'expirada' },
      ...(['issOtro', 'audOtra', 'sinExp', 'sinIat', 'vidaLarga', 'iatFuturo'] as const).map((claims) => ({ ...base, claims })),
    ];
    const config = await configDe(par(0));
    // Control positivo: el caso base sí se permite. Sin esto, un barrido que siempre rechaza pasaría.
    expect(await authorize(cabeceraDe('ok', await construirToken(base, AHORA_S, par(0), par(1))), config, AHORA_MS)).toEqual({ permitido: true });
    for (const variante of variantes) {
      const token = await construirToken(variante, AHORA_S, par(0), par(1));
      const resultado = await authorize(cabeceraDe(variante.forma, token), config, AHORA_MS);
      expect(resultado, JSON.stringify({ ...variante, rol: 'admin' })).toMatchObject({ permitido: false, estado: 401 });
    }
  });

  it('un token válido alterado en cualquier segmento, si cambian los bytes decodificados, nunca se autoriza', async () => {
    const config = await configDe(par(0));
    const tokens = {
      admin: await firmar(par(0).privada, claimsValidos({ rol: 'admin' })),
      usuario: await firmar(par(0).privada, claimsValidos({ rol: 'usuario' })),
    };
    // Controles positivos: sin alterar, los tokens se comportan como se espera.
    expect(await authorize(`Bearer ${tokens.admin}`, config, AHORA_MS)).toEqual({ permitido: true });
    expect(await authorize(`Bearer ${tokens.usuario}`, config, AHORA_MS)).toMatchObject({ permitido: false, estado: 403 });
    const CARACTERES = [...ALFABETO_B64, '.', '=', '+', '/', ' '];
    const arbAlteracion = fc.record({
      token: fc.constantFrom('admin', 'usuario'),
      segmento: fc.constantFrom(0, 1, 2),
      tipo: fc.constantFrom('reemplazar', 'eliminar', 'insertar', 'intercambiar'),
      posicion: fc.nat(100_000),
      caracter: fc.constantFrom(...CARACTERES),
    });
    let efectivas = 0;
    let inocuas = 0;
    await fc.assert(
      fc.asyncProperty(arbAlteracion, async (a) => {
        const original = tokens[a.token];
        const partes = original.split('.');
        const segmento = partes[a.segmento] ?? '';
        let nuevo: string;
        if (a.tipo === 'reemplazar') {
          const i = a.posicion % segmento.length;
          nuevo = segmento.slice(0, i) + a.caracter + segmento.slice(i + 1);
        } else if (a.tipo === 'eliminar') {
          const i = a.posicion % segmento.length;
          nuevo = segmento.slice(0, i) + segmento.slice(i + 1);
        } else if (a.tipo === 'insertar') {
          const i = a.posicion % (segmento.length + 1);
          nuevo = segmento.slice(0, i) + a.caracter + segmento.slice(i);
        } else {
          const i = a.posicion % segmento.length;
          const j = (i + 1) % segmento.length;
          const letras = [...segmento];
          [letras[i], letras[j]] = [letras[j] ?? '', letras[i] ?? ''];
          nuevo = letras.join('');
        }
        partes[a.segmento] = nuevo;
        const alterado = partes.join('.');
        // Una alteración que no cambia los bytes decodificados (por ejemplo, bits sobrantes del último carácter) no cuenta.
        if (huellaDecodificada(alterado) === huellaDecodificada(original)) {
          inocuas += 1;
          return;
        }
        efectivas += 1;
        const resultado = await authorize(`Bearer ${alterado}`, config, AHORA_MS);
        expect(resultado.permitido).toBe(false);
        if (!resultado.permitido) expect(resultado.estado).toBe(401);
      }),
      { numRuns: 300, seed: semilla(2) },
    );
    expect(efectivas).toBeGreaterThanOrEqual(150);
    expect(efectivas + inocuas).toBe(300);
  }, 60_000);

  it('un payload de admin pegado a la firma de otro token nunca se autoriza (escalada de rol por alteración)', async () => {
    const config = await configDe(par(0));
    const firmadoComoUsuario = await firmar(par(0).privada, claimsValidos({ rol: 'usuario' }));
    const comoAdmin = conSegmento(firmadoComoUsuario, 1, codificarBase64Url(JSON.stringify(claimsValidos({ rol: 'admin' }))));
    expect(huellaDecodificada(comoAdmin)).not.toBe(huellaDecodificada(firmadoComoUsuario));
    expect(await authorize(`Bearer ${comoAdmin}`, config, AHORA_MS)).toMatchObject({ permitido: false, estado: 401 });
  });

  it('roles que no son exactamente "admin" (mayúsculas, espacios, listas, objetos, otros claims) nunca autorizan: 403', async () => {
    const config = await configDe(par(0));
    // Control positivo del mismo camino: el rol exacto sí se permite.
    expect(await authorize(`Bearer ${await firmar(par(0).privada, claimsValidos({ rol: 'admin' }))}`, config, AHORA_MS)).toEqual({ permitido: true });
    const arbOtrosClaims = fc.record({
      role: fc.constantFrom<unknown>(undefined, 'admin', ['admin']),
      roles: fc.constantFrom<unknown>(undefined, ['admin'], 'admin'),
      scope: fc.constantFrom<unknown>(undefined, 'admin', 'write admin'),
      admin: fc.constantFrom<unknown>(undefined, true, 'admin'),
      is_admin: fc.constantFrom<unknown>(undefined, true),
    });
    await fc.assert(
      fc.asyncProperty(arbRolNoAdmin, arbOtrosClaims, async (rol, otros) => {
        const claims: JWTPayload = claimsValidos();
        delete claims['rol'];
        if (rol !== undefined) claims['rol'] = rol;
        for (const [nombre, valor] of Object.entries(otros)) if (valor !== undefined) claims[nombre] = valor;
        const resultado = await authorize(`Bearer ${await firmar(par(0).privada, claims)}`, config, AHORA_MS);
        expect(resultado).toMatchObject({ permitido: false, estado: 403 });
      }),
      { numRuns: 150, seed: semilla(3) },
    );
    // Casos concretos pedidos: solo cuenta `rol` y solo la cadena "admin" exacta.
    const concretos: Array<Record<string, unknown>> = [
      { rol: 'Admin' },
      { rol: 'ADMIN' },
      { rol: ' admin' },
      { rol: 'admin ' },
      { rol: ['admin'] },
      { rol: { admin: true } },
      { rol: undefined, role: 'admin' },
      { rol: undefined, roles: ['admin'] },
      { rol: undefined, scope: 'admin' },
      { rol: undefined, admin: true },
      { rol: undefined },
      { rol: 'usuario', role: 'admin', roles: ['admin'], scope: 'admin', admin: true },
    ];
    for (const extra of concretos) {
      const token = await firmar(par(0).privada, claimsValidos(extra as JWTPayload));
      expect(await authorize(`Bearer ${token}`, config, AHORA_MS), JSON.stringify(extra)).toMatchObject({ permitido: false, estado: 403 });
    }
  }, 60_000);

  it('alternar claves y configuraciones: un token firmado con una clave distinta de la configurada en esa llamada nunca se autoriza', async () => {
    const arbOperacion = fc.record({
      firmante: fc.constantFrom(0, 1, 2),
      configurada: fc.constantFrom(0, 1, 2),
      emisorOk: fc.boolean(),
      audienciaOk: fc.boolean(),
      rol: arbRol,
    });
    let autorizadas = 0;
    let cruzadas = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(arbOperacion, { minLength: 2, maxLength: 10 }), async (operaciones) => {
        // Las operaciones se ejecutan en orden y comparten el estado del módulo (la caché de la clave importada).
        for (const op of operaciones) {
          const config = await configDe(par(op.configurada), {
            ...(op.emisorOk ? {} : { emisor: 'otro-emisor' }),
            ...(op.audienciaOk ? {} : { audiencia: 'otra-audiencia' }),
          });
          const claims = claimsValidos();
          delete claims['rol'];
          if (op.rol !== undefined) claims['rol'] = op.rol;
          const token = await firmar(par(op.firmante).privada, claims);
          const resultado = await authorize(`Bearer ${token}`, config, AHORA_MS);
          const mismaClave = op.firmante === op.configurada;
          if (!mismaClave) cruzadas += 1;
          if (!mismaClave || !op.emisorOk || !op.audienciaOk) {
            expect(resultado).toMatchObject({ permitido: false, estado: 401 });
          } else if (op.rol === 'admin') {
            autorizadas += 1;
            expect(resultado).toEqual({ permitido: true });
          } else {
            expect(resultado).toMatchObject({ permitido: false, estado: 403 });
          }
        }
      }),
      { numRuns: 100, seed: semilla(4) },
    );
    expect(autorizadas).toBeGreaterThanOrEqual(5);
    expect(cruzadas).toBeGreaterThanOrEqual(50);
  }, 120_000);

  it('importaciones entrelazadas de claves (misma y distinta clave, en paralelo y en secuencia) no mezclan las configuraciones', async () => {
    const configs = await Promise.all([configDe(par(0)), configDe(par(1)), configDe(par(2)), configDe(par(0)), configDe(par(1))]);
    const claves = [0, 1, 2, 0, 1];
    for (const [i, config] of configs.entries()) {
      for (const firmante of [0, 1, 2]) {
        const token = await firmar(par(firmante).privada, claimsValidos());
        const resultado = await authorize(`Bearer ${token}`, config, AHORA_MS);
        if (firmante === claves[i]) expect(resultado).toEqual({ permitido: true });
        else expect(resultado).toMatchObject({ permitido: false, estado: 401 });
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// 3. Integración con manejar (el Worker completo, con fetch, registro y reloj simulados)
// ---------------------------------------------------------------------------------------------------------------------------

interface Llamada {
  readonly metodo?: string;
  readonly ruta?: string;
  readonly consulta?: string;
  /** Valores de la cabecera Authorization. Varios valores se añaden como cabeceras repetidas. */
  readonly autorizaciones?: readonly string[];
  readonly cabeceras?: ReadonlyArray<readonly [string, string]>;
  readonly cuerpo?: string;
  readonly env?: Env;
  readonly ahoraMs?: number;
  readonly github?: FetchInyectable;
  readonly registrar?: (linea: string) => void;
}
interface ResultadoLlamada {
  readonly respuesta: Response;
  readonly texto: string;
  readonly registros: string[];
  readonly github: ReadonlyArray<readonly [string, RequestInit]>;
}
async function llamar(l: Llamada = {}): Promise<ResultadoLlamada> {
  const registros: string[] = [];
  const github: Array<readonly [string, RequestInit]> = [];
  const respuestaGitHub: FetchInyectable = l.github ?? (async () => new Response(null, { status: 204 }));
  const enviar: FetchInyectable = (url, init) => {
    github.push([url, init]);
    return respuestaGitHub(url, init);
  };
  const metodo = l.metodo ?? 'POST';
  const cabeceras = new Headers();
  for (const valor of l.autorizaciones ?? []) cabeceras.append('authorization', valor);
  for (const [nombre, valor] of l.cabeceras ?? []) cabeceras.append(nombre, valor);
  const solicitud = new Request(`${ORIGEN}${l.ruta ?? RUTA_RECARGA}${l.consulta ?? ''}`, {
    method: metodo,
    headers: cabeceras,
    ...(l.cuerpo !== undefined && metodo !== 'GET' && metodo !== 'HEAD' ? { body: l.cuerpo } : {}),
  });
  const ahoraMs = l.ahoraMs ?? AHORA_MS;
  const respuesta = await manejar(solicitud, l.env ?? entorno(par(0).jwkPublico), {
    ahora: () => ahoraMs,
    registrar: l.registrar ?? ((linea) => registros.push(linea)),
    fetch: enviar,
  });
  return { respuesta, texto: await respuesta.text(), registros, github };
}

let fetchGlobal: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // Si algo llamara al `fetch` global (la red real), la prueba falla.
  fetchGlobal = vi.fn(() => {
    throw new Error('Una prueba intentó usar la red real');
  });
  vi.stubGlobal('fetch', fetchGlobal);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchGlobal).not.toHaveBeenCalled();
});

const IPS_VALIDAS = ['203.0.113.7', '198.51.100.255', '0.0.0.0', '255.255.255.255', '2001:db8::1', '::1', 'fe80::1'] as const;
const IPS_INVALIDAS = [
  'unknown',
  'localhost',
  '999.1.1.1',
  '1.2.3',
  '1.2.3.4, 5.6.7.8',
  '1.2.3.4:80',
  '[::1]',
  '01.2.3.4',
  'abc',
  '::g',
  '1:2:3:4:5:6:7:8:9',
  '<script>',
  'a'.repeat(100),
] as const;
interface CasoIp {
  readonly valor: string | null;
  readonly esperada: string;
}
const arbIp: fc.Arbitrary<CasoIp> = fc.oneof(
  fc.constantFrom(...IPS_VALIDAS).map((valor): CasoIp => ({ valor, esperada: valor })),
  fc.constantFrom(...IPS_INVALIDAS).map((valor): CasoIp => ({ valor, esperada: NO_DISPONIBLE })),
  fc.constant<CasoIp>({ valor: null, esperada: NO_DISPONIBLE }),
);
/** Cabeceras que un atacante podría añadir para intentar cambiar la decisión o el registro. Ninguna debe tener efecto. */
const CABECERAS_DISTRACTORAS: ReadonlyArray<readonly [string, string]> = [
  ['x-forwarded-for', '203.0.113.99'],
  ['x-forwarded-for', '1.2.3.4, 5.6.7.8'],
  ['x-real-ip', '198.51.100.1'],
  ['x-http-method-override', 'POST'],
  ['x-method-override', 'POST'],
  ['cookie', 'token=abc; rol=admin'],
  ['x-admin', 'true'],
  ['x-role', 'admin'],
  ['origin', 'https://admin.example'],
];
const arbDistractoras = fc.subarray([...CABECERAS_DISTRACTORAS], { maxLength: 4 });
const arbConsulta = fc.constantFrom('', '?rol=admin', '?token=abc', '?a=%0Ab', `?x=${'a'.repeat(500)}`, '?admin=true&rol=admin');
const arbCuerpo = fc.constantFrom<string | undefined>(undefined, '{"rol":"admin"}', 'x'.repeat(200_000));

/** Comprueba la respuesta y la única línea de registro de un rechazo. */
function verificarRechazo(r: ResultadoLlamada, esperado: { estado: 401 | 403; ahoraMs: number; ip: string; metodo: string }, secretos: readonly string[]): void {
  expect(r.respuesta.status).toBe(esperado.estado);
  expect(r.respuesta.headers.get('www-authenticate')).toBe(esperado.estado === 401 ? 'Bearer' : null);
  expect(r.respuesta.headers.get('cache-control')).toBe('no-store');
  expect(r.respuesta.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(JSON.parse(r.texto)).toEqual({ error: esperado.estado === 401 ? 'No autorizado.' : 'Prohibido.' });
  // El contenido queda sin cambios: ninguna llamada a GitHub.
  expect(r.github).toHaveLength(0);
  expect(r.registros).toHaveLength(1);
  const linea = r.registros[0] ?? '';
  expect(linea).not.toMatch(/[\r\n]/);
  const registro = JSON.parse(linea) as Record<string, unknown>;
  expect(Object.keys(registro).sort()).toEqual(['estado', 'evento', 'ip', 'metodo', 'motivo', 'recurso', 'timestamp']);
  expect(registro['evento']).toBe('admin_rechazo');
  expect(registro['estado']).toBe(esperado.estado);
  expect(registro['timestamp']).toBe(fechaUtcEsperada(esperado.ahoraMs));
  expect(registro['ip']).toBe(esperado.ip);
  expect(registro['recurso']).toBe(RUTA_RECARGA);
  expect(registro['metodo']).toBe(esperado.metodo);
  expect(MOTIVOS_CERRADOS).toContain(registro['motivo']);
  expect(registro['motivo'] === 'rol_insuficiente').toBe(esperado.estado === 403);
  // Ni la respuesta ni el registro contienen credenciales ni secretos.
  for (const salida of [r.texto, linea]) {
    for (const secreto of [...secretos, TOKEN_GITHUB_CANARIO, par(0).jwkPublico, 'Bearer']) {
      if (secreto.length > 0) expect(salida.includes(secreto), `la salida contiene "${secreto.slice(0, 20)}"`).toBe(false);
    }
  }
}

/** Fragmentos de una cabecera que no deben aparecer en ninguna salida: el valor completo, el token y cada segmento largo. */
function fragmentosSecretos(cabecera: string | null, token: string): string[] {
  const lista = [token, ...token.split('.').filter((s) => s.length >= 10)];
  if (cabecera !== null && cabecera.length >= 10) lista.push(cabecera);
  return lista;
}

describe('Property 26: integración con manejar', () => {
  it('rechazos 401 y 403: 0 llamadas a GitHub, una sola línea de registro correcta, IP, recurso y fecha, sin filtrar secretos', async () => {
    const conteo = { e401: 0, e403: 0 };
    await fc.assert(
      fc.asyncProperty(
        // Las formas con espacio al principio o al final se excluyen aquí: la API de cabeceras de HTTP recorta esos espacios.
        arbEscenario.filter((e) => e.forma !== 'espacioFinal' && e.forma !== 'espacioInicial' && !(esperadoDe(e).permitido)),
        arbDesplazamientoMs,
        fc.constantFrom(...METODOS),
        arbIp,
        arbDistractoras,
        arbConsulta,
        arbCuerpo,
        async (e, desplazamiento, metodo, ip, distractoras, consulta, cuerpo) => {
          const ahoraMs = AHORA_MS + desplazamiento;
          const token = await construirToken(e, Math.floor(ahoraMs / 1000), par(0), par(1));
          const cabecera = cabeceraDe(e.forma, token);
          const esperado = esperadoDe(e);
          if (esperado.permitido) throw new Error('El filtro debía excluir los casos permitidos');
          const r = await llamar({
            metodo,
            consulta,
            ahoraMs,
            autorizaciones: cabecera === null ? [] : [cabecera],
            cabeceras: [...(ip.valor === null ? [] : ([['cf-connecting-ip', ip.valor]] as const)), ...distractoras],
            ...(cuerpo === undefined ? {} : { cuerpo }),
          });
          verificarRechazo(r, { estado: esperado.estado, ahoraMs, ip: ip.esperada, metodo }, fragmentosSecretos(cabecera, token));
          if (esperado.estado === 401) conteo.e401 += 1;
          else conteo.e403 += 1;
        },
      ),
      { numRuns: 150, seed: semilla(5) },
    );
    expect(conteo.e401).toBeGreaterThanOrEqual(30);
    expect(conteo.e403).toBeGreaterThanOrEqual(5);
  }, 120_000);

  it('X-Forwarded-For y otras cabeceras no sustituyen a CF-Connecting-IP: sin esa cabecera la IP es "No disponible"', async () => {
    for (const [nombre, valor] of CABECERAS_DISTRACTORAS) {
      const r = await llamar({ cabeceras: [[nombre, valor]] });
      verificarRechazo(r, { estado: 401, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo: 'POST' }, []);
    }
    const r = await llamar({
      cabeceras: [
        ['x-forwarded-for', '203.0.113.99'],
        ['cf-connecting-ip', '198.51.100.7'],
      ],
    });
    verificarRechazo(r, { estado: 401, ahoraMs: AHORA_MS, ip: '198.51.100.7', metodo: 'POST' }, []);
  });

  it('solicitudes autorizadas (token auténtico, vigente y rol "admin"): una llamada a GitHub, 202 y ningún registro de rechazo', async () => {
    const arbVigente = fc.record({ vida: fc.integer({ min: 60, max: 900 }), edad: fc.nat(10_000) });
    let total = 0;
    await fc.assert(
      fc.asyncProperty(arbVigente, arbDesplazamientoMs, arbIp, arbDistractoras, arbConsulta, async (v, desplazamiento, ip, distractoras, consulta) => {
        const ahoraMs = AHORA_MS + desplazamiento;
        const ahoraS = Math.floor(ahoraMs / 1000);
        const iat = ahoraS - (v.edad % v.vida);
        const token = await firmar(par(0).privada, claimsValidos({ iat, exp: iat + v.vida }));
        const r = await llamar({
          ahoraMs,
          consulta,
          autorizaciones: [`Bearer ${token}`],
          cabeceras: [...(ip.valor === null ? [] : ([['cf-connecting-ip', ip.valor]] as const)), ...distractoras],
        });
        total += 1;
        expect(r.respuesta.status).toBe(202);
        expect(JSON.parse(r.texto)).toEqual({ estado: 'solicitado' });
        expect(r.github).toHaveLength(1);
        const [url, init] = r.github[0] ?? ['', {}];
        expect(url).toBe(URL_GITHUB);
        expect(init.method).toBe('POST');
        // El token de administración no se reenvía a GitHub ni sale en la respuesta. El de GitHub no sale en la respuesta.
        expect(JSON.stringify(init.headers)).not.toContain(token);
        expect(String(init.body)).not.toContain(token);
        expect(r.texto).not.toContain(token);
        expect(r.texto).not.toContain(TOKEN_GITHUB_CANARIO);
        expect(r.registros).toEqual([]);
      }),
      { numRuns: 100, seed: semilla(6) },
    );
    expect(total).toBe(100);
  }, 120_000);

  it('un fallo de GitHub con una credencial autorizada no es un rechazo de autorización: ni 401 ni 403 ni registro admin_rechazo', async () => {
    const token = await firmar(par(0).privada, claimsValidos());
    const casos: Array<{ nombre: string; github: FetchInyectable; estado: number }> = [
      { nombre: 'GitHub responde 404', github: async () => new Response(null, { status: 404 }), estado: 502 },
      { nombre: 'GitHub responde 401', github: async () => new Response(null, { status: 401 }), estado: 502 },
      { nombre: 'GitHub responde 403', github: async () => new Response(null, { status: 403 }), estado: 502 },
      { nombre: 'GitHub responde 500', github: async () => new Response(null, { status: 500 }), estado: 504 },
      {
        nombre: 'la red falla',
        github: async () => {
          throw new TypeError('fallo de red simulado');
        },
        estado: 504,
      },
    ];
    for (const caso of casos) {
      const r = await llamar({ autorizaciones: [`Bearer ${token}`], github: caso.github });
      expect(r.respuesta.status, caso.nombre).toBe(caso.estado);
      expect(r.github, caso.nombre).toHaveLength(1);
      expect(r.registros.some((linea) => linea.includes('admin_rechazo')), caso.nombre).toBe(false);
      expect(r.texto, caso.nombre).not.toContain(TOKEN_GITHUB_CANARIO);
      expect(r.texto, caso.nombre).not.toContain(token);
      for (const linea of r.registros) {
        expect(linea, caso.nombre).not.toContain(TOKEN_GITHUB_CANARIO);
        expect(linea, caso.nombre).not.toContain(token);
      }
    }
  });

  it('cada método HTTP con cada tipo de credencial: los rechazos de credencial ocurren antes que el método y no llaman a GitHub', async () => {
    const admin = await firmar(par(0).privada, claimsValidos({ rol: 'admin' }));
    const usuario = await firmar(par(0).privada, claimsValidos({ rol: 'usuario' }));
    const ajeno = await firmar(par(1).privada, claimsValidos({ rol: 'admin' }));
    for (const metodo of METODOS) {
      const sin = await llamar({ metodo });
      verificarRechazo(sin, { estado: 401, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo }, []);
      const comoUsuario = await llamar({ metodo, autorizaciones: [`Bearer ${usuario}`] });
      verificarRechazo(comoUsuario, { estado: 403, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo }, fragmentosSecretos(`Bearer ${usuario}`, usuario));
      const deOtraClave = await llamar({ metodo, autorizaciones: [`Bearer ${ajeno}`] });
      verificarRechazo(deOtraClave, { estado: 401, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo }, fragmentosSecretos(`Bearer ${ajeno}`, ajeno));
      // Con credencial de administrador, solo POST llega a GitHub. Los demás métodos reciben 405 y no se registra un rechazo.
      const comoAdmin = await llamar({ metodo, autorizaciones: [`Bearer ${admin}`] });
      if (metodo === 'POST') {
        expect(comoAdmin.respuesta.status).toBe(202);
        expect(comoAdmin.github).toHaveLength(1);
      } else {
        expect(comoAdmin.respuesta.status, metodo).toBe(405);
        expect(comoAdmin.respuesta.headers.get('allow'), metodo).toBe('POST');
        expect(comoAdmin.github, metodo).toHaveLength(0);
      }
      expect(comoAdmin.registros, metodo).toEqual([]);
    }
  });

  it('un token válido puesto en la consulta, en una cookie o en otra cabecera no sirve como credencial', async () => {
    const admin = await firmar(par(0).privada, claimsValidos({ rol: 'admin' }));
    const usuario = await firmar(par(0).privada, claimsValidos({ rol: 'usuario' }));
    const intentos: Llamada[] = [
      { consulta: `?token=${admin}` },
      { consulta: `?access_token=${admin}&rol=admin` },
      { cabeceras: [['cookie', `token=${admin}`]] },
      { cabeceras: [['x-authorization', `Bearer ${admin}`]] },
      { cabeceras: [['proxy-authorization', `Bearer ${admin}`]] },
      { cabeceras: [['x-http-method-override', 'POST'], ['x-forwarded-for', '203.0.113.9']], metodo: 'GET' },
      { cuerpo: JSON.stringify({ token: admin, rol: 'admin' }) },
      { cuerpo: 'x'.repeat(1_000_000) },
    ];
    for (const intento of intentos) {
      const r = await llamar(intento);
      verificarRechazo(r, { estado: 401, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo: intento.metodo ?? 'POST' }, [admin]);
    }
    // Con una credencial de rol no admin, la consulta `?rol=admin` no cambia el 403.
    const r = await llamar({ consulta: '?rol=admin', autorizaciones: [`Bearer ${usuario}`] });
    verificarRechazo(r, { estado: 403, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo: 'POST' }, [usuario]);
    // La consulta nunca entra en el recurso del registro.
    expect(JSON.parse(r.registros[0] ?? '{}')).toMatchObject({ recurso: RUTA_RECARGA });
  });

  it('cabeceras Authorization repetidas o ambiguas se rechazan con 401 y sin llamar a GitHub', async () => {
    const admin = await firmar(par(0).privada, claimsValidos({ rol: 'admin' }));
    const usuario = await firmar(par(0).privada, claimsValidos({ rol: 'usuario' }));
    const combinaciones: ReadonlyArray<readonly string[]> = [
      [`Bearer ${admin}`, `Bearer ${admin}`],
      [`Bearer ${admin}`, `Bearer ${usuario}`],
      [`Bearer ${usuario}`, `Bearer ${admin}`],
      ['Bearer x', `Bearer ${admin}`],
      [`Bearer ${admin}`, 'Basic abc'],
      [`Bearer ${admin}, Bearer ${admin}`],
      [`Bearer ${admin},`],
      [`Bearer ${admin} Bearer ${admin}`],
    ];
    for (const autorizaciones of combinaciones) {
      const r = await llamar({ autorizaciones });
      expect(r.respuesta.status, autorizaciones.join(' | ').slice(0, 60)).toBe(401);
      expect(r.github).toHaveLength(0);
      expect(r.registros).toHaveLength(1);
      const registro = JSON.parse(r.registros[0] ?? '{}') as Record<string, unknown>;
      expect(registro['evento']).toBe('admin_rechazo');
      expect(MOTIVOS_CERRADOS).toContain(registro['motivo']);
      expect(registro['motivo']).not.toBe('rol_insuficiente');
      expect(r.registros[0]).not.toContain(admin);
    }
  });

  it('claves alternadas entre llamadas y llamadas en paralelo: cada llamada se decide con la clave de su propia configuración', async () => {
    const entornos = [0, 1, 2].map((i) => entorno(par(i).jwkPublico));
    const tokens = await Promise.all([0, 1, 2].map((i) => firmar(par(i).privada, claimsValidos({ rol: 'admin' }))));
    // En secuencia, alternando entornos (la clave importada se guarda en memoria entre llamadas).
    for (const orden of [[0, 1, 0, 2, 2, 1, 0], [1, 0, 1, 0, 2, 1, 2]]) {
      for (const [paso, indiceEntorno] of orden.entries()) {
        const firmante = (paso * 5 + indiceEntorno + 1) % 3;
        const r = await llamar({ env: entornos[indiceEntorno] as Env, autorizaciones: [`Bearer ${tokens[firmante]}`] });
        if (firmante === indiceEntorno) {
          expect(r.respuesta.status).toBe(202);
          expect(r.github).toHaveLength(1);
        } else {
          expect(r.respuesta.status).toBe(401);
          expect(r.github).toHaveLength(0);
          expect(r.registros).toHaveLength(1);
        }
      }
    }
    // En paralelo: 18 llamadas con las 9 combinaciones de entorno y firmante, dos veces.
    const combinaciones = [0, 1, 2].flatMap((e) => [0, 1, 2].map((f) => [e, f] as const));
    const llamadas = await Promise.all(
      [...combinaciones, ...combinaciones].map(([e, f]) => llamar({ env: entornos[e] as Env, autorizaciones: [`Bearer ${tokens[f]}`] })),
    );
    for (const [i, r] of llamadas.entries()) {
      const [e, f] = [...combinaciones, ...combinaciones][i] ?? [0, 0];
      expect(r.respuesta.status, `entorno ${e}, firmante ${f}`).toBe(e === f ? 202 : 401);
      expect(r.github).toHaveLength(e === f ? 1 : 0);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// 4. Caracterizaciones: lo que hace hoy el Worker. No son parte de la Property 26 y no deciden la política.
// ---------------------------------------------------------------------------------------------------------------------------

describe('Property 26: caracterizaciones de la política vigente (no son parte de la propiedad)', () => {
  const firmarAdmin = (claims: JWTPayload = {}): Promise<string> => firmar(par(0).privada, claimsValidos(claims));
  const decidir = async (cabecera: string | null, ahoraMs = AHORA_MS) => authorize(cabecera, await configDe(par(0)), ahoraMs);
  const rechazado = (estado: 401 | 403, motivo: string) => ({ permitido: false, estado, motivo });

  it('solo se acepta ES256: HS256, "none" y otros algoritmos dan 401 algoritmo_no_permitido', async () => {
    const claims = claimsValidos();
    const hs256 = await firmar(new TextEncoder().encode(par(0).jwkPublico), claims, { alg: 'HS256' });
    const sinFirma = `${codificarBase64Url('{"alg":"none"}')}.${codificarBase64Url(JSON.stringify(claims))}.${FIRMA_FALSA}`;
    const rs256 = `${codificarBase64Url('{"alg":"RS256"}')}.${codificarBase64Url(JSON.stringify(claims))}.${FIRMA_FALSA}`;
    for (const token of [hs256, sinFirma, rs256]) expect(await decidir(`Bearer ${token}`)).toEqual(rechazado(401, 'algoritmo_no_permitido'));
    expect(await decidir(`Bearer ${await firmar(par(1).privada, claims)}`)).toEqual(rechazado(401, 'firma_invalida'));
  });

  it('iss y aud deben ser exactos (aud puede ser una lista de un solo elemento)', async () => {
    expect(await decidir(`Bearer ${await firmarAdmin({ iss: 'EMISOR-DE-PRUEBA' })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmarAdmin({ iss: `${EMISOR} ` })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmarAdmin({ aud: 'otra' })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmarAdmin({ aud: [AUDIENCIA, 'otra'] })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmar(par(0).privada, { exp: AHORA_S + 600, iat: AHORA_S, aud: AUDIENCIA, rol: 'admin' })}`)).toEqual(
      rechazado(401, 'claims_invalidos'),
    );
    expect(await decidir(`Bearer ${await firmar(par(0).privada, { exp: AHORA_S + 600, iat: AHORA_S, iss: EMISOR, rol: 'admin' })}`)).toEqual(
      rechazado(401, 'claims_invalidos'),
    );
    expect(await decidir(`Bearer ${await firmarAdmin({ aud: [AUDIENCIA] })}`)).toEqual({ permitido: true });
  });

  it('vida máxima de 15 minutos, iat no futuro y exp igual al instante actual ya está vencido', async () => {
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S, exp: AHORA_S + 900 })}`)).toEqual({ permitido: true });
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S, exp: AHORA_S + 901 })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S + 1, exp: AHORA_S + 61 })}`)).toEqual(rechazado(401, 'claims_invalidos'));
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S - 600, exp: AHORA_S })}`)).toEqual(rechazado(401, 'expirado'));
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S - 600, exp: AHORA_S + 1 })}`)).toEqual({ permitido: true });
    expect(await decidir(`Bearer ${await firmarAdmin({ iat: AHORA_S - 600, exp: AHORA_S - 1 })}`)).toEqual(rechazado(401, 'expirado'));
  });

  it('nbf es opcional: en el futuro da aun_no_valido, igual al instante actual se permite y un valor que no es número es inválido', async () => {
    expect(await decidir(`Bearer ${await firmarAdmin({ nbf: AHORA_S + 1 })}`)).toEqual(rechazado(401, 'aun_no_valido'));
    expect(await decidir(`Bearer ${await firmarAdmin({ nbf: AHORA_S })}`)).toEqual({ permitido: true });
    expect(await decidir(`Bearer ${await firmarAdmin({ nbf: 'mañana' as unknown as number })}`)).toEqual(rechazado(401, 'claims_invalidos'));
  });

  it('esquema Bearer sin distinguir mayúsculas, con un solo espacio, y límite de 2048 caracteres de token', async () => {
    const token = await firmarAdmin();
    expect(await decidir(`bearer ${token}`)).toEqual({ permitido: true });
    expect(await decidir(`BEARER ${token}`)).toEqual({ permitido: true });
    expect(await decidir(`Bearer\t${token}`)).toEqual(rechazado(401, 'esquema_invalido'));
    expect(await decidir(`Basic ${token}`)).toEqual(rechazado(401, 'esquema_invalido'));
    expect(await decidir('Bearer')).toEqual(rechazado(401, 'esquema_invalido'));
    expect(await decidir('Bearer ')).toEqual(rechazado(401, 'token_malformado'));
    expect(await decidir(`Bearer  ${token}`)).toEqual(rechazado(401, 'token_malformado'));
    expect(await decidir(null)).toEqual(rechazado(401, 'sin_credencial'));
    expect(await decidir('')).toEqual(rechazado(401, 'sin_credencial'));
    expect(await decidir(`Bearer ${'a'.repeat(2048)}`)).toEqual(rechazado(401, 'token_malformado'));
    expect(await decidir(`Bearer ${'a'.repeat(2049)}`)).toEqual(rechazado(401, 'token_demasiado_grande'));
  });

  it('405 con Allow: POST para un método distinto de POST con credencial de administrador, y 401 con WWW-Authenticate: Bearer', async () => {
    const admin = await firmarAdmin();
    const noPost = await llamar({ metodo: 'PUT', autorizaciones: [`Bearer ${admin}`] });
    expect(noPost.respuesta.status).toBe(405);
    expect(noPost.respuesta.headers.get('allow')).toBe('POST');
    expect(noPost.github).toHaveLength(0);
    const sin = await llamar();
    expect(sin.respuesta.status).toBe(401);
    expect(sin.respuesta.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('rutas distintas de /admin/reload: 404 sin autenticar, sin llamar a GitHub y sin registro (también con credencial de administrador)', async () => {
    const admin = await firmarAdmin();
    const rutas = ['/', '/admin', '/admin/', '/admin/reload/', '/admin/RELOAD', '/ADMIN/reload', '/admin/reload/x', '/admin//reload', '//admin/reload', '/admin/reload%2F', '/admin/reload.json', '/reload'];
    for (const ruta of rutas) {
      for (const autorizaciones of [[], [`Bearer ${admin}`]]) {
        const r = await llamar({ ruta, autorizaciones });
        expect(r.respuesta.status, ruta).toBe(404);
        expect(r.github, ruta).toHaveLength(0);
        expect(r.registros, ruta).toEqual([]);
        expect(r.respuesta.headers.get('www-authenticate'), ruta).toBeNull();
      }
    }
    // La URL se normaliza antes de decidir la ruta: estas formas llegan a /admin/reload y reciben el mismo tratamiento que ella.
    for (const ruta of ['/admin/../admin/reload', '/admin/./reload']) {
      const r = await llamar({ ruta });
      expect(r.respuesta.status, ruta).toBe(401);
      expect(JSON.parse(r.registros[0] ?? '{}')).toMatchObject({ evento: 'admin_rechazo', recurso: RUTA_RECARGA });
    }
  });

  it('el método se registra solo si está en la lista corta; cualquier otro se registra como OTRO', async () => {
    const casos: ReadonlyArray<readonly [string, string]> = [
      ['PROPFIND', 'OTRO'],
      ['propfind', 'OTRO'],
      ['X-METODO-RARO', 'OTRO'],
    ];
    for (const [enviado, registrado] of casos) {
      const r = await llamar({ metodo: enviado });
      verificarRechazo(r, { estado: 401, ahoraMs: AHORA_MS, ip: NO_DISPONIBLE, metodo: registrado }, []);
    }
  });

  it('un fallo al escribir el registro no cambia la respuesta de rechazo', async () => {
    const r = await llamar({
      registrar: () => {
        throw new Error('registro caído');
      },
    });
    expect(r.respuesta.status).toBe(401);
    expect(r.github).toHaveLength(0);
  });

  it('configuración JWT inválida: 503 sin llamar a GitHub y SIN línea admin_rechazo (posible brecha frente al Requisito 15.10)', async () => {
    // DISCREPANCIA POSIBLE, NO RESUELTA AQUÍ. El Requisito 15.10 pide registrar los intentos rechazados. Cuando la configuración
    // JWT falta o es inválida, el Worker responde 503 (falla cerrado) y escribe solo `admin_config_invalida`, sin fecha, IP, recurso
    // ni método del intento. Si el equipo considera que esas solicitudes cuentan como intentos rechazados, falta un registro.
    // Esta prueba solo documenta el comportamiento actual. No se modificó el Worker y la decisión es del equipo.
    const jwk = par(0).jwkPublico;
    const conPrivada = JSON.stringify({ ...(JSON.parse(jwk) as object), d: 'valor-ficticio-de-prueba' });
    const entornos: Array<{ nombre: string; env: Env }> = [
      { nombre: 'sin clave', env: entorno(jwk, { ADMIN_JWT_PUBLIC_KEY: undefined }) },
      { nombre: 'clave que no es JSON', env: entorno('no es json') },
      { nombre: 'clave con parte privada', env: entorno(conPrivada) },
      { nombre: 'sin emisor', env: entorno(jwk, { ADMIN_JWT_ISSUER: undefined }) },
      { nombre: 'sin audiencia', env: entorno(jwk, { ADMIN_JWT_AUDIENCE: '' }) },
    ];
    const admin = await firmarAdmin();
    for (const { nombre, env } of entornos) {
      for (const autorizaciones of [[], [`Bearer ${admin}`]]) {
        const r = await llamar({ env, autorizaciones, cabeceras: [['cf-connecting-ip', '203.0.113.7']] });
        expect(r.respuesta.status, nombre).toBe(503);
        expect(r.github, nombre).toHaveLength(0);
        expect(r.registros.map((l) => (JSON.parse(l) as { evento: string }).evento), nombre).toEqual(['admin_config_invalida']);
        expect(r.registros.some((l) => l.includes('admin_rechazo')), nombre).toBe(false);
      }
    }
  });

  it('configuración de GitHub inválida con credencial de administrador: 503 sin llamar a GitHub y sin registro de rechazo', async () => {
    const admin = await firmarAdmin();
    const r = await llamar({ env: entorno(par(0).jwkPublico, { ADMIN_GITHUB_TOKEN: undefined }), autorizaciones: [`Bearer ${admin}`] });
    expect(r.respuesta.status).toBe(503);
    expect(r.github).toHaveLength(0);
    expect(r.registros.map((l) => (JSON.parse(l) as { evento: string }).evento)).toEqual(['admin_config_invalida']);
  });
});
