/** @fileoverview Reviewed UTF-8 JSON-array reader: key allowlisting, hard exclusions, and layout signatures. */
import { describe, expect, it } from 'vitest';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { jsonLayoutSignature, jsonRows } from '../../src/services/mirror/json-rows.js';

const basqueAllowedKeys = new Set([
  'Apellidos',
  'Batallon',
  'Biografia',
  'Causamuerte',
  'Edad',
  'Estadocivil',
  'Fechafallecimiento',
  'Fechanacimiento',
  'Filiacionpoliticasocial',
  'Fuentes',
  'Lugarfallecimiento',
  'Lugarinhumacion',
  'Municipiodomicilio',
  'Municipiofallecimiento',
  'Municipionacimiento',
  'Nombre',
  'Numhijos',
  'Profesion',
  'Provinciadomicilio',
  'Provinciafallecimiento',
  'Provincianacimiento',
]);

const basqueIgnoredKeys = new Set(['Nombrehijos']);

const syntheticBasqueSample = [
  {
    Apellidos: 'Ezezaguna/Desconocido',
    Nombre: 'Fixture',
    Provinciadomicilio: 'Gipuzkoa',
    Municipiodomicilio: 'Donostia / San Sebastián',
    Fechafallecimiento: '1936-09-23',
    Lugarfallecimiento: 'Donostia / San Sebastián',
    Provinciafallecimiento: 'Gipuzkoa',
    Lugarinhumacion: 'Donostia / San Sebastián, Cementerio Fixture',
    Fuentes: 'Libro de cementerio Fixture',
  },
  {
    Apellidos: 'Fixture Agirre',
    Nombre: 'Iñaki',
    Provincianacimiento: 'Cáceres',
    Municipionacimiento: 'Plasencia',
    Fechanacimiento: '1910-05-14',
    Fechafallecimiento: '1937-04-26',
    Provinciafallecimiento: 'Bizkaia',
    Municipiofallecimiento: 'Gernika-Lumo',
    Batallon: 'Batallón Fixture de África nº 3',
    Causamuerte: 'Combate',
    Edad: '26',
    Estadocivil: 'Soltero',
    Profesion: 'Carpintero',
    Fuentes: 'Registro Fixture',
  },
  {
    Apellidos: 'Fixture Mendizabal',
    Nombre: 'Miren',
    Provinciadomicilio: 'Araba / Álava',
    Municipiodomicilio: 'Vitoria-Gasteiz',
    Fechafallecimiento: '1938-01-12',
    Filiacionpoliticasocial: 'Sindical',
    Numhijos: '1',
    Nombrehijos: 'SYNTHETIC-EXCLUDED-CHILD',
    Biografia: 'Nota sintética de prueba con caracteres UTF-8: áéíóúñ.',
  },
];
const syntheticBasqueSampleBytes = Buffer.from(JSON.stringify(syntheticBasqueSample), 'utf8');

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) {
    yield bytes.subarray(i, i + size);
  }
}

async function collectRows(gen: AsyncIterable<Record<string, string>>) {
  const rows: Record<string, string>[] = [];
  for await (const row of gen) rows.push(row);
  return rows;
}

describe('jsonLayoutSignature', () => {
  it('matches the verified 22-key Basque Civil War SHA-256 layout signature regardless of key order', () => {
    const all22 = [...basqueAllowedKeys, ...basqueIgnoredKeys].reverse();
    expect(jsonLayoutSignature(all22)).toBe(
      '6eb09cc823f22d4ab6c8792077cb41f619733af7a11b82f7df7c5a4d57af120f',
    );
    expect(jsonLayoutSignature([...all22, 'Apellidos', 'Nombre'])).toBe(
      '6eb09cc823f22d4ab6c8792077cb41f619733af7a11b82f7df7c5a4d57af120f',
    );
  });
});

describe('jsonRows — synthetic Basque Civil War fixture', () => {
  it('reads synthetic fixture identically across Buffer, Uint8Array, string, and split UTF-8 AsyncIterable', async () => {
    const inputs = [
      syntheticBasqueSampleBytes,
      new Uint8Array(
        syntheticBasqueSampleBytes.buffer,
        syntheticBasqueSampleBytes.byteOffset,
        syntheticBasqueSampleBytes.byteLength,
      ),
      syntheticBasqueSampleBytes.toString('utf8'),
      chunked(syntheticBasqueSampleBytes, 7),
    ];

    let observedSig: string | undefined;
    let observedKeys: readonly string[] = [];

    for (const input of inputs) {
      const rows = await collectRows(
        jsonRows(input, {
          name: 'victimas_guerra_civil.json',
          allowedKeys: basqueAllowedKeys,
          ignoredKeys: basqueIgnoredKeys,
          onSignature(sig, keys) {
            observedSig = sig;
            observedKeys = keys;
          },
        }),
      );
      expect(rows).toHaveLength(3);
      expect(rows[0]).toEqual({
        Apellidos: 'Ezezaguna/Desconocido',
        Nombre: 'Fixture',
        Provinciadomicilio: 'Gipuzkoa',
        Municipiodomicilio: 'Donostia / San Sebastián',
        Fechafallecimiento: '1936-09-23',
        Lugarfallecimiento: 'Donostia / San Sebastián',
        Provinciafallecimiento: 'Gipuzkoa',
        Lugarinhumacion: 'Donostia / San Sebastián, Cementerio Fixture',
        Fuentes: 'Libro de cementerio Fixture',
      });
      expect(Object.getPrototypeOf(rows[0])).toBeNull();
      expect(rows[1]?.Provincianacimiento).toBe('Cáceres');
      expect(rows[1]?.Batallon).toBe('Batallón Fixture de África nº 3');
      // Sparse keys absent from row 0 must stay absent rather than fabricated.
      expect('Fechanacimiento' in rows[0]!).toBe(false);
      // Hard-excluded key on row 2 must never leave the reader.
      expect(JSON.stringify(rows)).not.toContain('SYNTHETIC-EXCLUDED-CHILD');
    }

    expect(observedSig).toBe(jsonLayoutSignature(observedKeys));
    expect(observedKeys).toContain('Nombrehijos');

    // Passing the verified expectedSignature succeeds; a wrong signature throws SourceIdentityError.
    const verified = await collectRows(
      jsonRows(syntheticBasqueSampleBytes, {
        name: 'victimas_guerra_civil.json',
        allowedKeys: basqueAllowedKeys,
        ignoredKeys: basqueIgnoredKeys,
        expectedSignature: observedSig,
      }),
    );
    expect(verified).toHaveLength(3);

    await expect(
      collectRows(
        jsonRows(syntheticBasqueSampleBytes, {
          name: 'victimas_guerra_civil.json',
          allowedKeys: basqueAllowedKeys,
          ignoredKeys: basqueIgnoredKeys,
          expectedSignature: '0'.repeat(64),
        }),
      ),
    ).rejects.toThrow(SourceIdentityError);
  });
});

describe('jsonRows — schema validation, hard exclusions, and error boundaries', () => {
  it('strips hard-excluded keys like Nombrehijos so they never leave the reader', async () => {
    const payload = JSON.stringify([
      {
        Apellidos: 'Etxebarria',
        Nombre: 'Jon',
        Nombrehijos: 'LIVING-CHILD-SENTINEL',
        Numhijos: '2',
      },
      {
        Apellidos: 'Agirre',
        Nombre: 'Miren',
        Nombrehijos: null,
      },
    ]);

    let observedKeys: readonly string[] = [];
    const rows = await collectRows(
      jsonRows(payload, {
        name: 'basque.json',
        allowedKeys: basqueAllowedKeys,
        ignoredKeys: basqueIgnoredKeys,
        onSignature: (_sig, keys) => {
          observedKeys = keys;
        },
      }),
    );

    expect(rows).toEqual([
      { Apellidos: 'Etxebarria', Nombre: 'Jon', Numhijos: '2' },
      { Apellidos: 'Agirre', Nombre: 'Miren' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('LIVING-CHILD-SENTINEL');
    expect(JSON.stringify(rows)).not.toContain('Nombrehijos');
    // Observed keys still record ignored keys for layout signature tracking.
    expect(observedKeys).toContain('Nombrehijos');
  });

  it('rejects an unreviewed key anywhere in the array before yielding row 0', async () => {
    const payload = JSON.stringify([
      { Apellidos: 'First', Nombre: 'Ok' },
      { Apellidos: 'Second', Nombre: 'Bad', UnexpectedField: 'PRIVATE-VALUE-SENTINEL' },
    ]);

    const gen = jsonRows(payload, {
      name: 'basque.json',
      allowedKeys: basqueAllowedKeys,
      ignoredKeys: basqueIgnoredKeys,
    });
    const first = gen.next();
    await expect(first).rejects.toThrow(SourceIdentityError);
    await expect(first).rejects.toThrow('Unexpected JSON key in basque.json.');
    await expect(first).rejects.not.toThrow('PRIVATE-VALUE-SENTINEL');
  });

  it('rejects __proto__ keys without polluting prototypes', async () => {
    const payload = '[{"Apellidos":"Safe","__proto__":{"polluted":"yes"}}]';
    await expect(
      collectRows(jsonRows(payload, { name: 'proto.json', allowedKeys: basqueAllowedKeys })),
    ).rejects.toThrow(SourceIdentityError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('handles empty arrays and UTF-8 BOM cleanly', async () => {
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('[]')]);
    expect(
      await collectRows(jsonRows(withBom, { name: 'empty.json', allowedKeys: basqueAllowedKeys })),
    ).toEqual([]);
  });

  it.each([
    ['malformed JSON', '[{"Apellidos":"SECRET-SNIPPET"'],
    ['object root', '{"Apellidos":"NotAnArray"}'],
    ['scalar root', '"just a string"'],
    ['null root', 'null'],
    ['null element', '[null]'],
    ['array element', '[["nested"]]'],
    ['numeric allowed value', '[{"Apellidos":42}]'],
    ['null allowed value', '[{"Apellidos":null}]'],
    ['nested object allowed value', '[{"Apellidos":{"nested":"x"}}]'],
  ])('rejects %s with SourceIdentityError and leaks no raw content', async (_, raw) => {
    const promise = collectRows(
      jsonRows(raw, { name: 'bad.json', allowedKeys: basqueAllowedKeys }),
    );
    await expect(promise).rejects.toThrow(SourceIdentityError);
    await expect(promise).rejects.not.toThrow('SECRET-SNIPPET');
    await expect(promise).rejects.not.toHaveProperty('cause');
  });

  it('rejects invalid UTF-8 bytes and payloads exceeding maxBytes', async () => {
    const invalidUtf8 = Buffer.from([0x5b, 0xff, 0xfe, 0x5d]);
    await expect(
      collectRows(jsonRows(invalidUtf8, { name: 'bad-utf8.json', allowedKeys: basqueAllowedKeys })),
    ).rejects.toThrow('Invalid text encoding in bad-utf8.json.');

    await expect(
      collectRows(
        jsonRows(chunked(syntheticBasqueSampleBytes, 512), {
          name: 'oversize.json',
          allowedKeys: basqueAllowedKeys,
          maxBytes: 100,
        }),
      ),
    ).rejects.toThrow('exceeds reviewed size');
  });

  it('honors AbortSignal cancellation', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled-by-test'));
    await expect(
      collectRows(
        jsonRows(syntheticBasqueSampleBytes, {
          name: 'abort.json',
          allowedKeys: basqueAllowedKeys,
          signal: controller.signal,
        }),
      ),
    ).rejects.toThrow('cancelled-by-test');
  });
});
