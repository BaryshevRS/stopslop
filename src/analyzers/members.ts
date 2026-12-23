import type { CohesionUnit, Member, MemberKind, OxcNode, ParsedFile } from '../types.js';
import { childNodes, exportedDeclaration, isNode, isTypeNode, nodeList, walk } from '../walk.js';
import { isFunctionNode, patternNames, resolveModuleRefs } from './module-refs.js';

// Extraction of cohesion members from a module and from each class. References
// are resolved by scope for modules and by `this.<member>` for classes.

type ComplexityOf = (fnNode: OxcNode) => number;

interface RawMember {
  name: string;
  kind: MemberKind;
  node: OxcNode; // subtree to resolve refs over
  exported: boolean;
  line: number;
  loc: number;
  complexity: number;
}

function locOf(file: ParsedFile, node: OxcNode): number {
  return file.lineAt(node.end) - file.lineAt(node.start) + 1;
}

/** Resolve references once every member name of the unit is known. */
function resolveMembers(raw: RawMember[], refsOf: (member: RawMember, names: Set<string>) => Set<string>): Member[] {
  const names = new Set(raw.map(m => m.name));

  return raw.map(member => {
    const { node: _, ...rest } = member;

    return { ...rest, refs: member.kind === 'function' ? refsOf(member, names) : new Set<string>() };
  });
}

// ── module extraction ───────────────────────────────────────────────────────

interface Declared {
  name: string;
  kind: MemberKind;
  node: OxcNode;
  /** The function whose complexity counts towards the member. */
  fn?: OxcNode;
}

function declaredByName(node: OxcNode, kind: MemberKind, fn?: OxcNode): Declared[] {
  return isNode(node.id) ? [{ name: String(node.id.name), kind, node, fn }] : [];
}

function declaredVariable(node: OxcNode): Declared[] {
  // Destructured top-level bindings are not members.
  if (!isNode(node.id) || node.id.type !== 'Identifier') return [];

  return isFunctionNode(node.init) ? declaredByName(node, 'function', node.init) : declaredByName(node, 'state');
}

function declaredMembers(declaration: OxcNode): Declared[] {
  switch (declaration.type) {
    case 'FunctionDeclaration':
      return declaredByName(declaration, 'function', declaration);
    case 'ClassDeclaration':
    case 'ClassExpression':
      return declaredByName(declaration, 'function');
    case 'TSEnumDeclaration':
      return declaredByName(declaration, 'state');
    case 'VariableDeclaration':
      return nodeList(declaration.declarations).flatMap(declaredVariable);
    default:
      return [];
  }
}

export function extractModule(file: ParsedFile, complexityOf: ComplexityOf): CohesionUnit {
  const raw = nodeList(file.program.body).flatMap(statement => {
    const exported = exportedDeclaration(statement);

    return declaredMembers(exported ?? statement).map(
      ({ name, kind, node, fn }): RawMember => ({
        name,
        kind,
        node,
        exported: exported !== undefined,
        line: file.lineAt(node.start),
        loc: locOf(file, node),
        complexity: fn ? complexityOf(fn) : 0,
      }),
    );
  });

  return {
    kind: 'module',
    name: file.relPath,
    file: file.relPath,
    line: 1,
    members: resolveMembers(raw, (m, names) => resolveModuleRefs(m.node, names, m.name)),
    clusters: [],
    hubs: [],
  };
}

// ── class-level reference resolution (this.<member>) ────────────────────────

/** `X` when the node is a plain `this.X` access. */
function thisMemberName(node: unknown): string | undefined {
  if (!isNode(node) || node.type !== 'MemberExpression' || node.computed) return undefined;

  if (!isNode(node.object) || node.object.type !== 'ThisExpression') return undefined;

  return isNode(node.property) ? String(node.property.name) : undefined;
}

/** `this.X` accesses inside `root` where X ∈ targets. */
function resolveClassRefs(root: OxcNode, targets: Set<string>, self?: string): Set<string> {
  const refs = new Set<string>();

  walk(root, {
    enter(node) {
      const name = thisMemberName(node);

      if (name !== undefined && name !== self && targets.has(name)) refs.add(name);
    },
  });

  return refs;
}

// ── class extraction ─────────────────────────────────────────────────────────

/** Extract a CohesionUnit for each class declared in the file. */
export function extractClasses(
  file: ParsedFile,
  complexityOf: ComplexityOf,
  { includeConstructorRefs = false }: { includeConstructorRefs?: boolean } = {},
): CohesionUnit[] {
  const units: CohesionUnit[] = [];

  walk(file.program, {
    enter(node) {
      if ((node.type === 'ClassDeclaration' || node.type === 'ClassExpression') && isNode(node.body)) {
        units.push(extractOneClass(file, node, complexityOf, includeConstructorRefs));
      }
    },
  });

  return units;
}

function isInjectCall(node: unknown): boolean {
  // `inject(Foo)` — Angular-style DI.
  return (
    isNode(node) &&
    node.type === 'CallExpression' &&
    isNode(node.callee) &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'inject'
  );
}

function isConstructor(element: OxcNode): boolean {
  return element.type === 'MethodDefinition' && element.kind === 'constructor';
}

function fieldKind(value: unknown): MemberKind {
  if (isFunctionNode(value)) return 'function';

  return isInjectCall(value) ? 'dependency' : 'state';
}

function elementName(element: OxcNode): string {
  const key = element.key as OxcNode;

  return String(key.name ?? key.value ?? '');
}

/** A method or field declared in the class body. */
function classMember(file: ParsedFile, element: OxcNode, complexityOf: ComplexityOf): RawMember[] {
  const isMethod = element.type === 'MethodDefinition';

  if (!isMethod && element.type !== 'PropertyDefinition') return [];

  const name = elementName(element);

  if (!name) return [];

  const value = isNode(element.value) ? element.value : undefined;

  return [
    {
      name,
      kind: isMethod ? 'function' : fieldKind(value),
      node: value ?? element,
      exported: false,
      line: file.lineAt(element.start),
      loc: locOf(file, element),
      complexity: value && (isMethod || isFunctionNode(value)) ? complexityOf(value) : 0,
    },
  ];
}

/** Constructor parameter properties are dependency fields. */
function parameterFields(file: ParsedFile, ctor: OxcNode): RawMember[] {
  return nodeList(ctor.params).flatMap(param => {
    if (param.type !== 'TSParameterProperty') return [];

    const names = new Set<string>();
    patternNames(param, names);

    return [...names].map(name => constructorField(file, name, 'dependency', param, param));
  });
}

/** Implicit fields assigned as `this.x = ...` in the constructor. */
function assignedFields(file: ParsedFile, ctor: OxcNode): RawMember[] {
  const fields: RawMember[] = [];

  walk(ctor, {
    enter(node) {
      if (node.type !== 'AssignmentExpression') return;

      const name = thisMemberName(node.left);

      if (!name) return;

      const value = isNode(node.right) ? node.right : node;
      fields.push(constructorField(file, name, isFunctionNode(value) ? 'function' : 'state', value, node));
    },
  });

  return fields;
}

function constructorField(
  file: ParsedFile,
  name: string,
  kind: MemberKind,
  node: OxcNode,
  declaration: OxcNode,
): RawMember {
  return { name, kind, node, exported: false, line: file.lineAt(declaration.start), loc: 1, complexity: 0 };
}

function extractOneClass(
  file: ParsedFile,
  cls: OxcNode,
  complexityOf: ComplexityOf,
  includeConstructorRefs: boolean,
): CohesionUnit {
  const elements = nodeList((cls.body as OxcNode).body);
  // The constructor is excluded from clustering (LCOM4); it only declares fields.
  const ctor = elements.findLast(isConstructor)?.value as OxcNode | undefined;
  const raw = elements.filter(el => !isConstructor(el)).flatMap(el => classMember(file, el, complexityOf));
  const fieldNames = new Set(elements.filter(el => el.type === 'PropertyDefinition').map(elementName));

  for (const field of ctor ? [...parameterFields(file, ctor), ...assignedFields(file, ctor)] : []) {
    if (fieldNames.has(field.name)) continue;

    fieldNames.add(field.name);
    raw.push(field);
  }

  const members = resolveMembers(raw, (m, names) => resolveClassRefs(m.node, names, m.name));

  return {
    kind: 'class',
    name: isNode(cls.id) ? String(cls.id.name) : '<anonymous>',
    file: file.relPath,
    line: file.lineAt(cls.start),
    members,
    ...(includeConstructorRefs && ctor
      ? { constructorRefs: resolveClassRefs(ctor, new Set(members.map(m => m.name))) }
      : {}),
    clusters: [],
    hubs: [],
  };
}
