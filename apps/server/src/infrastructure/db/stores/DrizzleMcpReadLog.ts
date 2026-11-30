import type { McpRead, McpReadLog } from '../../../application/ports/McpReadLog.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { mcpReads } from '../schema.ts'

export class DrizzleMcpReadLog implements McpReadLog {
  constructor(private readonly db: Db) {}

  async record({ contextId, version, userId, at }: McpRead): Promise<void> {
    await this.db.insert(mcpReads).values({ contextId, version, userId, at: isoDate(at) })
  }
}
