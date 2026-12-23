import type { Principal } from "./principal.js";

type Kind = "text" | "number" | "boolean";

export class Field<T, Optional extends boolean = false> {
  declare readonly _type: T;
  constructor(
    readonly kind: Kind,
    readonly isOptional: Optional,
    readonly isSemantic = false,
  ) {}

  /** Allow the field to be empty (null). */
  optional(): Field<T, true> {
    return new Field<T, true>(this.kind, true, this.isSemantic);
  }

  /** Include this text in the row's embedding. The framework keeps it in sync. */
  semantic(this: Field<string, Optional>): Field<string, Optional> {
    return new Field<string, Optional>(this.kind, this.isOptional, true);
  }
}

export const text = () => new Field<string>("text", false);
export const number = () => new Field<number>("number", false);
export const boolean = () => new Field<boolean>("boolean", false);

export type Shape = Record<string, Field<any, boolean>>;

type Value<F> = F extends Field<infer T, infer O> ? (O extends true ? T | null : T) : never;
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: S[K] extends Field<any, true> ? K : never;
}[keyof S];

export type Row<S extends Shape> = { id: string } & { [K in keyof S]: Value<S[K]> };
export type Insert<S extends Shape> = { id?: string } & {
  [K in Exclude<keyof S, OptionalKeys<S>>]: Value<S[K]>;
} & { [K in OptionalKeys<S>]?: Value<S[K]> };
export type Where<S extends Shape> = Partial<Row<S>>;

/** true = every row, false = no rows, or an exact match the row must satisfy. */
export type Policy<S extends Shape> = (principal: Principal) => boolean | Where<S>;

export interface Model<S extends Shape = Shape> {
  name: string;
  fields: S;
  read: Policy<S>;
  write: Policy<S>;
}

const IDENTIFIER = /^[a-z][a-zA-Z0-9_]{0,50}$/;

/** Define a table. With no `read` or `write` policy, access is denied. */
export function model<const S extends Shape>(
  name: string,
  options: { fields: S; read?: Policy<S>; write?: Policy<S> },
): Model<S> {
  for (const id of [name, ...Object.keys(options.fields)]) {
    if (!IDENTIFIER.test(id)) throw new Error(`Invalid model or field name: "${id}"`);
  }
  if ("id" in options.fields) throw new Error(`"${name}": the id field is added automatically`);
  return {
    name,
    fields: options.fields,
    read: options.read ?? (() => false),
    write: options.write ?? (() => false),
  };
}
