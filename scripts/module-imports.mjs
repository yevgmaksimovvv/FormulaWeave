import ts from 'typescript';

function isOrdinaryProperty(node) {
  const owner = node.parent;
  if (owner.name !== node) return false;
  if (ts.isPropertyAccessExpression(owner)) {
    const object = ts.skipOuterExpressions(owner.expression);
    if (ts.isMetaProperty(object)) return false;
    return !ts.isIdentifier(object) ||
      !['module', 'global', 'globalThis', 'window', 'self'].includes(object.text);
  }
  // Shorthand {require} also reads the loader. Only skip explicit keys.
  return ts.isPropertyAssignment(owner) || ts.isPropertyDeclaration(owner) ||
    ts.isMethodDeclaration(owner) || ts.isAccessor(owner) ||
    ts.isPropertySignature(owner) || ts.isMethodSignature(owner);
}

// Parse before bundling. Tree shaking and type erasure would hide dependencies.
export function importsOf(file, text) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = [];
  function location(offset) {
    const { line, character } = tree.getLineAndCharacterOfPosition(offset);
    return file + ':' + (line + 1) + ':' + (character + 1);
  }
  function fail(offset, message) {
    throw Error(location(offset) + ' ' + message);
  }
  for (const error of tree.parseDiagnostics) {
    fail(error.start, ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  for (const ref of [...tree.referencedFiles, ...tree.typeReferenceDirectives]) {
    fail(ref.pos, 'Используйте явный import вместо /// <reference>.');
  }

  function add(node, path, names) {
    const offset = node.getStart(tree);
    if (!path || !ts.isStringLiteralLike(path)) {
      fail(offset, 'Для проверки границ укажите путь импорта строковым литералом.');
    }
    imports.push({ file, location: location(offset), specifier: path.text, names });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      // Only a static, named value import can match a legacy exception.
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const names = bindings && ts.isNamedImports(bindings) && !clause.name && !clause.isTypeOnly &&
        !node.attributes && !bindings.elements.some(el => el.isTypeOnly)
        ? bindings.elements.map(el => (el.propertyName ?? el.name).text).sort() : undefined;
      add(node, node.moduleSpecifier, names);
    } else if ((ts.isExportDeclaration(node) && node.moduleSpecifier) || ts.isJSDocImportTag(node)) {
      add(node, node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node)) {
      add(node, node.argument.literal);
    } else if (ts.isExternalModuleReference(node)) {
      add(node, node.expression);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node, node.arguments[0]);
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword &&
               node.name.text !== 'meta') {
      fail(node.getStart(tree), 'Неподдерживаемая форма импорта import.' + node.name.text + '.');
    } else if (ts.isIdentifier(node) && node.text === 'require' && !isOrdinaryProperty(node)) {
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node) {
        fail(node.getStart(tree), 'Ожидается прямой вызов require со строковым литералом.');
      }
      add(call, call.arguments[0]);
    }
    node.jsDoc?.forEach(visit);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return imports;
}
