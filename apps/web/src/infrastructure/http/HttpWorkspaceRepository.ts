import type {
  CreateWorkspaceCommand,
  EntryQuery,
  UpdateWorkspaceCommand,
  NewEntryCommand,
  WorkspaceListFilter,
  WorkspaceRepository,
} from '../../application/ports/WorkspaceRepository.ts'
import { ContextNotFoundError, WorkspaceNotFoundError } from '@mnemo/domain/shared/errors.ts'
import { UI_SESSION_LABEL } from '@mnemo/domain/sessions/session.ts'
import {
  type EntryPage,
  type OpenQuestionList,
  type WorkspaceDetail,
  type WorkspaceEntry,
  type WorkspaceList,
} from '@mnemo/domain/workspaces/types.ts'
import { unwrap, type ApiClient } from './apiClient.ts'
import { toWorkspaceDetail, toWorkspaceList } from './mappers.ts'

/** Le 404 de l'API est générique (`NOT_FOUND`) : pour un workspace, c'est un WorkspaceNotFoundError. */
async function workspaceCall<T>(slug: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw error instanceof ContextNotFoundError ? new WorkspaceNotFoundError(slug) : error
  }
}

export class HttpWorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly api: ApiClient) {}

  async list(filter: WorkspaceListFilter): Promise<WorkspaceList> {
    return toWorkspaceList(
      await unwrap(this.api.GET('/api/workspaces', { params: { query: { status: filter } } })),
    )
  }

  get(slug: string): Promise<WorkspaceDetail> {
    return workspaceCall(slug, async () =>
      toWorkspaceDetail(
        await unwrap(this.api.GET('/api/workspaces/{slug}', { params: { path: { slug } } })),
      ),
    )
  }

  async create(command: CreateWorkspaceCommand): Promise<WorkspaceDetail> {
    return toWorkspaceDetail(
      await unwrap(
        this.api.POST('/api/workspaces', {
          body: {
            ...command,
            repos: [...command.repos],
            linkedContextIds: [...command.linkedContextIds],
            notifyWebhook: command.notifyWebhook ?? null,
          },
        }),
      ),
    )
  }

  close(slug: string): Promise<WorkspaceDetail> {
    return workspaceCall(slug, async () =>
      toWorkspaceDetail(
        await unwrap(this.api.POST('/api/workspaces/{slug}/close', { params: { path: { slug } } })),
      ),
    )
  }

  delete(slug: string): Promise<void> {
    return workspaceCall(slug, async () => {
      await unwrap(this.api.DELETE('/api/workspaces/{slug}', { params: { path: { slug } } }))
    })
  }

  readEntries(slug: string, query: EntryQuery): Promise<EntryPage> {
    return workspaceCall(slug, () =>
      unwrap(this.api.GET('/api/workspaces/{slug}/entries', { params: { path: { slug }, query } })),
    )
  }

  postEntry(slug: string, entry: NewEntryCommand): Promise<WorkspaceEntry> {
    return workspaceCall(slug, () =>
      unwrap(
        this.api.POST('/api/workspaces/{slug}/entries', {
          params: { path: { slug } },
          body: {
            session: UI_SESSION_LABEL,
            repo: null,
            kind: entry.kind,
            body: entry.body,
            files: [],
            replyTo: entry.replyTo ?? null,
          },
        }),
      ),
    )
  }

  async openQuestions(): Promise<OpenQuestionList> {
    return unwrap(this.api.GET('/api/questions'))
  }

  updateSettings(slug: string, command: UpdateWorkspaceCommand): Promise<WorkspaceDetail> {
    return workspaceCall(slug, async () =>
      toWorkspaceDetail(
        await unwrap(
          this.api.PATCH('/api/workspaces/{slug}', {
            params: { path: { slug } },
            body: { notifyWebhook: command.notifyWebhook },
          }),
        ),
      ),
    )
  }

  sendTestNotification(slug: string): Promise<{ readonly delivered: boolean }> {
    return workspaceCall(slug, () =>
      unwrap(this.api.POST('/api/workspaces/{slug}/notify-test', { params: { path: { slug } } })),
    )
  }

  forceReleaseClaim(slug: string, claimId: string): Promise<void> {
    return workspaceCall(slug, async () => {
      await unwrap(
        this.api.DELETE('/api/workspaces/{slug}/claims/{id}', {
          params: { path: { slug, id: claimId }, query: { force: 'true' } },
        }),
      )
    })
  }
}
