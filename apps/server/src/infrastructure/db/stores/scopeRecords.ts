/**
 * Portée en base (colonnes `*_scope_kind` / `*_scope_value`), partagée par les contextes et les
 * missions : `personal` réservée à son propriétaire, `team` visible de tous, `project` selon l'accès
 * repo du viewer (`repoVisibleIn`).
 */
import { sql, type AnyColumn, type SQL } from 'drizzle-orm'

import type { Scope, ScopeKind } from '@context-hub/domain/context/types.ts'

import type { Viewer } from '../../../application/viewer.ts'

export interface ScopeColumns {
  readonly kind: AnyColumn
  readonly value: AnyColumn
}

/** Condition SQL : la ligne est visible du `viewer`. */
export function visibleIn(columns: ScopeColumns, viewer: Viewer): SQL {
  return sql`(${columns.kind} <> 'personal' or ${columns.value} = ${viewer.userId})`
}

function inList(expression: SQL, values: ReadonlySet<string>): SQL {
  if (values.size === 0) return sql`false`
  return sql`${expression} in (${sql.join(
    [...values].map((value) => sql`${value}`),
    sql`, `,
  )})`
}

/**
 * Condition SQL : l'objet rattaché au repo `repo` (`owner/name`), créé par `creator`, est visible du
 * `viewer` selon son accès repo (règle `canSeeRepo` du domaine, comparaison en minuscules).
 */
export function repoVisibleIn(repo: SQL | AnyColumn, creator: AnyColumn, viewer: Viewer): SQL {
  const access = viewer.repoAccess
  if (access.kind === 'unrestricted') return sql`true`
  const owner = sql`lower(split_part(${repo}, '/', 1))`
  const verifiable = inList(owner, access.owners)
  return sql`((${verifiable} and ${inList(sql`lower(${repo})`, access.repos)}) or (not ${verifiable} and ${creator} = ${viewer.userId}))`
}

export function scopeOf(kind: ScopeKind, value: string): Scope {
  switch (kind) {
    case 'personal':
      return { kind, owner: value }
    case 'project':
      return { kind, repo: value }
    case 'team':
      return { kind, team: value }
  }
}

export function scopeColumns(scope: Scope): { scopeKind: ScopeKind; scopeValue: string } {
  switch (scope.kind) {
    case 'personal':
      return { scopeKind: scope.kind, scopeValue: scope.owner }
    case 'project':
      return { scopeKind: scope.kind, scopeValue: scope.repo }
    case 'team':
      return { scopeKind: scope.kind, scopeValue: scope.team }
  }
}
