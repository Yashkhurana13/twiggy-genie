import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('keeps dataset JSON imports out of components and app entry points', () => {
  const violations: string[] = [];
  function scan(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { scan(path); continue; }
      if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        const specifier = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ? node.moduleSpecifier
          : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require') ? node.arguments[0] : undefined;
        if (specifier && ts.isStringLiteralLike(specifier) && /(?:^|\/)data\/.*\.json$/.test(specifier.text)) violations.push(`${path}: ${specifier.text}`);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  scan(resolve('src/components'));
  scan(resolve('src/app'));
  expect(violations).toEqual([]);
});
