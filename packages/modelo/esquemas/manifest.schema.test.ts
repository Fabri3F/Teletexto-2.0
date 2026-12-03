import { Ajv, type ValidateFunction } from 'ajv';
import { describe, expect, it } from 'vitest';
import { IDS_RECURSO, MAX_TITULO_PAGINA, NUMERO_PAGINA_MAXIMO, NUMERO_PAGINA_MINIMO } from '../constantes.ts';
import type { Manifiesto } from '../tipos.ts';
import { ESQUEMAS, ID_ESQUEMA_MANIFEST, esquemaComun, esquemaManifest } from './index.ts';

// Tarea 2.8 (Requisitos 9.7 y 17.2). `manifest.schema.json` describe el archivo /manifest.json que genera la ingesta. Las reglas que un
// JSON Schema draft-07 no puede expresar (orden de las páginas, ruta contra número, orden de los recursos, fecha real y umbrales)
// las prueba `tools/ingest/manifiesto.test.ts`.

const HASH_A = 'a'.repeat(64);
const HASH_B = '0123456789abcdef'.repeat(4);

const valido = (): Manifiesto => ({
  version: '1',
  generadoEn: '2026-11-21T12:00:00Z',
  paginas: [
    { numero: 100, titulo: 'Portada', ruta: '/p/100.json', hash: HASH_A, bytes: 673, umbralHoras: 24 },
    { numero: 101, titulo: 'Alertas y emergencias', ruta: '/p/101.json', hash: HASH_B, bytes: 279, umbralHoras: 6 },
  ],
  recursos: [
    { id: 'alertas', ruta: '/d/alertas.json', hash: HASH_A, bytes: 6290 },
    { id: 'geo', ruta: '/geo/departamentos.json', hash: HASH_B, bytes: 223767 },
  ],
});

function validador(): ValidateFunction<Manifiesto> {
  const ajv = new Ajv({ allErrors: true, strict: true });
  for (const esquema of ESQUEMAS) ajv.addSchema(esquema);
  const validar = ajv.getSchema<Manifiesto>(ID_ESQUEMA_MANIFEST);
  if (!validar) throw new Error('El esquema del manifiesto no está registrado');
  return validar;
}
const validar = validador();

/** Copia profunda del manifiesto válido con un cambio. */
function con(cambio: (m: Record<string, any>) => void): unknown {
  const copia = JSON.parse(JSON.stringify(valido())) as Record<string, any>;
  cambio(copia);
  return copia;
}

describe('manifest.schema.json: registro', () => {
  it('está en ESQUEMAS, con su id, y compila en modo estricto junto con los demás', () => {
    expect(ESQUEMAS).toContain(esquemaManifest);
    expect(esquemaManifest.$id).toBe(ID_ESQUEMA_MANIFEST);
    expect(ID_ESQUEMA_MANIFEST).toBe('teletexto/manifest.schema.json');
    expect(ESQUEMAS[0]).toBe(esquemaComun);
    expect(typeof validar).toBe('function');
  });

  it('acepta un manifiesto bien formado', () => {
    expect(validar(valido()), JSON.stringify(validar.errors)).toBe(true);
  });
});

describe('manifest.schema.json: rechaza lo que no es un manifiesto', () => {
  const casos: Array<[string, (m: Record<string, any>) => void]> = [
    ['versión distinta de "1"', (m) => (m['version'] = '2')],
    ['versión numérica', (m) => (m['version'] = 1)],
    ['sin versión', (m) => delete m['version']],
    ['sin generadoEn', (m) => delete m['generadoEn']],
    ['generadoEn que no es una fecha', (m) => (m['generadoEn'] = 'ayer')],
    ['generadoEn con hora local', (m) => (m['generadoEn'] = '2026-11-21T12:00:00-05:00')],
    ['sin paginas', (m) => delete m['paginas']],
    ['paginas vacías', (m) => (m['paginas'] = [])],
    ['sin recursos', (m) => delete m['recursos']],
    ['propiedad de más en la raíz', (m) => (m['extra'] = 1)],
    ['propiedad de más en una página', (m) => (m['paginas'][0]['extra'] = 1)],
    ['propiedad de más en un recurso', (m) => (m['recursos'][0]['extra'] = 1)],
    ['número de página menor de 100', (m) => (m['paginas'][0]['numero'] = 99)],
    ['número de página mayor de 999', (m) => (m['paginas'][0]['numero'] = 1000)],
    ['número de página decimal', (m) => (m['paginas'][0]['numero'] = 100.5)],
    ['título vacío', (m) => (m['paginas'][0]['titulo'] = '')],
    ['título de 41 caracteres', (m) => (m['paginas'][0]['titulo'] = 'x'.repeat(41))],
    ['ruta sin barra inicial', (m) => (m['paginas'][0]['ruta'] = 'p/100.json')],
    ['ruta de dos dígitos', (m) => (m['paginas'][0]['ruta'] = '/p/99.json')],
    ['ruta con cero inicial', (m) => (m['paginas'][0]['ruta'] = '/p/0100.json')],
    ['ruta con otra extensión', (m) => (m['paginas'][0]['ruta'] = '/p/100.JSON')],
    ['ruta que sale de /p/', (m) => (m['paginas'][0]['ruta'] = '/p/../100.json')],
    ['hash con mayúsculas', (m) => (m['paginas'][0]['hash'] = 'A'.repeat(64))],
    ['hash de 63 caracteres', (m) => (m['paginas'][0]['hash'] = 'a'.repeat(63))],
    ['hash de 65 caracteres', (m) => (m['paginas'][0]['hash'] = 'a'.repeat(65))],
    ['hash con prefijo', (m) => (m['paginas'][0]['hash'] = `sha256:${HASH_A}`)],
    ['hash que no es hexadecimal', (m) => (m['paginas'][0]['hash'] = 'g'.repeat(64))],
    ['bytes negativos', (m) => (m['paginas'][0]['bytes'] = -1)],
    ['bytes decimales', (m) => (m['paginas'][0]['bytes'] = 1.5)],
    ['bytes como texto', (m) => (m['paginas'][0]['bytes'] = '673')],
    ['umbralHoras cero', (m) => (m['paginas'][0]['umbralHoras'] = 0)],
    ['umbralHoras decimal', (m) => (m['paginas'][0]['umbralHoras'] = 6.5)],
    ['sin umbralHoras', (m) => delete m['paginas'][0]['umbralHoras']],
    ['un solo recurso', (m) => m['recursos'].pop()],
    ['tres recursos', (m) => m['recursos'].push({ ...m['recursos'][0] })],
    ['recurso con id desconocido', (m) => (m['recursos'][0]['id'] = 'otro')],
    ['alertas con otra ruta', (m) => (m['recursos'][0]['ruta'] = '/d/otra.json')],
    ['geo con otra ruta', (m) => (m['recursos'][1]['ruta'] = '/geo/otra.json')],
    ['alertas con la ruta de geo', (m) => (m['recursos'][0]['ruta'] = '/geo/departamentos.json')],
    ['recurso sin hash', (m) => delete m['recursos'][1]['hash']],
    ['recurso con hash inválido', (m) => (m['recursos'][1]['hash'] = 'xyz')],
  ];
  it.each(casos)('%s', (_nombre, cambio) => {
    expect(validar(con(cambio))).toBe(false);
    expect(validar.errors?.length ?? 0).toBeGreaterThan(0);
  });

  it.each([[null], [[]], ['texto'], [5], [undefined]])('rechaza %j', (valor) => {
    expect(validar(valor)).toBe(false);
  });
});

describe('manifest.schema.json: coherencia con las constantes y el tipo Manifiesto', () => {
  it('los ids de recurso del esquema son exactamente IDS_RECURSO', () => {
    const ids = [esquemaManifest.$defs.recursoAlertas.properties.id.const, esquemaManifest.$defs.recursoGeo.properties.id.const];
    expect(ids).toEqual([...IDS_RECURSO]);
  });

  it('el título admite el mismo máximo que la página y el número, el rango del Número_de_Página', () => {
    expect(esquemaManifest.$defs.entradaPagina.properties.titulo.maxLength).toBe(MAX_TITULO_PAGINA);
    expect(esquemaComun.$defs.numeroPagina.minimum).toBe(NUMERO_PAGINA_MINIMO);
    expect(esquemaComun.$defs.numeroPagina.maximum).toBe(NUMERO_PAGINA_MAXIMO);
  });

  it('declara exactamente las propiedades de Manifiesto, de sus páginas y de sus recursos', () => {
    expect(Object.keys(esquemaManifest.properties).sort()).toEqual(['generadoEn', 'paginas', 'recursos', 'version']);
    expect(Object.keys(esquemaManifest.$defs.entradaPagina.properties).sort()).toEqual(['bytes', 'hash', 'numero', 'ruta', 'titulo', 'umbralHoras']);
    expect(Object.keys(esquemaManifest.$defs.recursoAlertas.properties).sort()).toEqual(['bytes', 'hash', 'id', 'ruta']);
    expect(Object.keys(esquemaManifest.$defs.recursoGeo.properties).sort()).toEqual(['bytes', 'hash', 'id', 'ruta']);
  });

  it('un objeto del tipo Manifiesto, con los 900 números de página posibles, cumple el esquema', () => {
    for (let numero = NUMERO_PAGINA_MINIMO; numero <= NUMERO_PAGINA_MAXIMO; numero += 1) {
      const m = valido();
      m.paginas = [{ numero, titulo: 'x'.repeat(MAX_TITULO_PAGINA), ruta: `/p/${numero}.json`, hash: HASH_A, bytes: 0, umbralHoras: 1 }];
      expect(validar(m), `página ${numero}`).toBe(true);
    }
  });
});
