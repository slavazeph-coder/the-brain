import { describe, expect, it } from '../test/tinyVitest.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ONTOLOGY_FILE, ONTOLOGY_ID, ONTOLOGY_PATH, ONTOLOGY_RULES, ONTOLOGY_SITE, RECORD_FORMATS, RECORD_KINDS, ontologyDocument, resolvePointer } from './ontology.js';
import { SITE, renderOntologyFile } from './renderConnectPages.js';
import { VERIFIED_PATH } from './connectPages.js';
import { VERIFICATION_VERSION } from './verifiedRecord.js';
import { LICENCES, LICENCE_CREDIT } from './connectLicences.js';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(path.join(PUBLIC, file), 'utf8'));
const ids = RECORD_KINDS.map((kind) => kind.id);

describe('Physical context ontology v0.1', () => {
  it('has eight kinds with unique ids, in chain order', () => {
    expect(ids).toEqual(['property', 'room', 'system', 'asset', 'issue', 'evidence', 'approval', 'action']);
    expect(new Set(ids).size).toBe(ids.length);
    for (const kind of RECORD_KINDS) {
      expect(kind.name.length > 0).toBe(true);
      expect(kind.definition.length > 0).toBe(true);
      expect(kind.holds.length > 0).toBe(true);
      expect(kind.standards.length > 0).toBe(true);
    }
  });

  it('relates kinds only to kinds it defines', () => {
    for (const kind of RECORD_KINDS) {
      expect(kind.relations.length > 0).toBe(true);
      for (const relation of kind.relations) {
        if (!ids.includes(relation.target)) throw new Error(`${kind.id} ${relation.verb} ${relation.target}, which is not a kind`);
        expect(relation.verb.trim().length > 0).toBe(true);
      }
    }
  });

  it('points only at fields the published schemas have', () => {
    for (const kind of RECORD_KINDS) {
      for (const home of kind.today) {
        const format = RECORD_FORMATS[home.format];
        if (!format) throw new Error(`${kind.id} lives in ${home.format}, which is not a record format`);
        const schema = readJson(format.file);
        expect(Boolean(schema.$id || schema.title)).toBe(true);
        if (resolvePointer(schema, home.pointer) === undefined) throw new Error(`${kind.id}: ${home.pointer} does not resolve in ${format.file}`);
        expect(home.what.length > 0).toBe(true);
      }
    }
  });

  it('says what is missing whenever a kind is not fully held', () => {
    for (const kind of RECORD_KINDS) {
      if (kind.status === 'live') {
        expect(kind.today.length > 0).toBe(true);
        expect(kind.gap).toBe(null);
      } else {
        expect(typeof kind.gap).toBe('string');
        expect(String(kind.gap).length > 0).toBe(true);
      }
      if (kind.status === 'planned') expect(kind.today).toHaveLength(0);
      if (kind.status === 'partial') expect(kind.today.length > 0).toBe(true);
    }
    expect(RECORD_KINDS.find((kind) => kind.id === 'action')?.status).toBe('planned');
  });

  it('publishes the same document the source describes (run npm run build:connect after editing ontology.js)', () => {
    const file = renderOntologyFile();
    expect(file.path).toBe(ONTOLOGY_FILE);
    if (readFileSync(path.join(PUBLIC, file.file), 'utf8') !== file.text) throw new Error(`public/${file.file} is out of date: run npm run build:connect`);
    const published = readJson(file.file);
    expect(published).toEqual(ontologyDocument({ verificationPage: VERIFIED_PATH, verificationVersion: VERIFICATION_VERSION }));
    expect(published.id).toBe(ONTOLOGY_ID);
    expect(published.status).toBe('draft');
    expect(published.chain).toEqual(ids);
    expect(published.url).toBe(`${SITE}${ONTOLOGY_FILE}`);
    expect(published.page).toBe(`${SITE}${ONTOLOGY_PATH}`);
    expect(published.rules.map((/** @type {any} */ rule) => rule.id)).toEqual(ONTOLOGY_RULES.map((rule) => rule.id));
    expect(published.mappings).toMatch(/^Informative/);
  });

  it('carries its licence in the file, and keeps the names out of it', () => {
    const published = readJson(renderOntologyFile().file);
    expect(published.license).toEqual({ name: LICENCES.text.name, spdx: 'CC-BY-4.0', url: LICENCES.text.url, credit: LICENCE_CREDIT });
    expect(published.terms).toContain('The name XIO, alone or with other words, is not included.');
  });

  it('names the site the pages are built for', () => {
    expect(ONTOLOGY_SITE).toBe(SITE);
  });

  it('cannot be changed through the exported constants', () => {
    expect(Object.isFrozen(RECORD_KINDS)).toBe(true);
    for (const kind of RECORD_KINDS) {
      expect(Object.isFrozen(kind)).toBe(true);
      expect(Object.isFrozen(kind.today)).toBe(true);
    }
    const document = ontologyDocument({ verificationPage: VERIFIED_PATH, verificationVersion: VERIFICATION_VERSION });
    document.kinds[0].holds.push('changed');
    expect(RECORD_KINDS[0].holds.includes('changed')).toBe(false);
  });
});

describe('resolvePointer', () => {
  const doc = { a: { 'b/c': { 'd~e': 1 }, list: ['x', 'y'] }, zero: 0, nothing: null };

  it('follows keys, array indexes and escaped characters', () => {
    expect(resolvePointer(doc, '')).toBe(doc);
    expect(resolvePointer(doc, '/a/b~1c/d~0e')).toBe(1);
    expect(resolvePointer(doc, '/a/list/1')).toBe('y');
    expect(resolvePointer(doc, '/zero')).toBe(0);
    expect(resolvePointer(doc, '/nothing')).toBe(null);
  });

  it('answers undefined for a missing key or a pointer that is not one', () => {
    expect(resolvePointer(doc, '/a/missing')).toBe(undefined);
    expect(resolvePointer(doc, '/nothing/deeper')).toBe(undefined);
    expect(resolvePointer(doc, '/zero/deeper')).toBe(undefined);
    expect(resolvePointer(doc, 'a')).toBe(undefined);
    expect(resolvePointer(doc, '/a/b/c')).toBe(undefined);
  });
});
