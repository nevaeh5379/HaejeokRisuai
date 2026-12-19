import type { Message } from "../../../shared/protocol/domain/database.ts";
import type {
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
} from "../../../shared/storage/src/sqlStorage.ts";
import * as branchUtils from "../utils/branch.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const branchLog = namespaceLogger("branch");

/**
 * PostgreSQL `BranchStorage` implementation conforming to `ISqlStorage["branch"]`.
 * `ISqlStorage["branch"]` 계약을 구현하는 PostgreSQL `BranchStorage` 클래스입니다.
 */

export class BranchStorage implements ISqlStorageDomain<"branch"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Lists all branches for a chat
   */
  async list(chatId: string): Promise<SqlChatBranchSummary[]> {
    const startedAt = Date.now();
    branchLog.debug("branch.list start", { chatId });
    const branches = await branchUtils.listChatBranches(this.ctx.db, chatId);
    branchLog.debug("branch.list done", {
      chatId,
      count: branches.length,
      ms: Date.now() - startedAt,
    });
    return branches;
  }

  /**
   * Retrieves branch graph data
   */
  async graph(chatId: string): Promise<SqlChatBranchGraphData> {
    const startedAt = Date.now();
    branchLog.debug("branch.graph start", { chatId });
    const graph = await branchUtils.loadChatBranchGraph(this.ctx.db, chatId);
    branchLog.debug("branch.graph done", {
      chatId,
      branches: graph.branches.length,
      messages: graph.messages.length,
      ms: Date.now() - startedAt,
    });
    return graph;
  }

  /**
   * Retrieves a paginated slice of branch graph data
   */
  async graphPage(
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> {
    const startedAt = Date.now();
    branchLog.debug("branch.graphPage start", { chatId, offset, limit });
    const page = await branchUtils.loadChatBranchGraphPage(
      this.ctx.db,
      chatId,
      offset,
      limit,
    );
    branchLog.debug("branch.graphPage done", {
      chatId,
      count: page.messages.length,
      total: page.total,
      hasMore: page.hasMore,
      ms: Date.now() - startedAt,
    });
    return page;
  }

  /**
   * Loads messages belonging to a branch
   */
  async messages(
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> {
    const startedAt = Date.now();
    branchLog.debug("branch.messages start", {
      chatId,
      branchId,
      messageLimit: options?.messageLimit ?? null,
      mode: options?.mode ?? null,
    });
    const messages = await branchUtils.loadBranchMessages(
      this.ctx.db,
      chatId,
      branchId,
      options,
    );
    branchLog.debug("branch.messages done", {
      chatId,
      branchId,
      count: messages.length,
      ms: Date.now() - startedAt,
    });
    return messages;
  }

  /**
   * Creates a new chat branch
   */
  async create(
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> {
    const startedAt = Date.now();
    branchLog.debug("branch.create start", {
      chatId: input.chatId,
      branchId: input.id,
      parentBranchId: input.parentBranchId ?? null,
      forkMessageId: input.forkMessageId ?? null,
      reason: input.reason,
    });
    const summary = await branchUtils.createChatBranch(
      this.ctx.db,
      input,
      this.ctx.setCurrentRevision,
    );
    branchLog.debug("branch.create done", {
      chatId: input.chatId,
      branchId: summary.id,
      ms: Date.now() - startedAt,
    });
    return summary;
  }

  /**
   * Activates a branch for the chat
   */
  async activate(chatId: string, branchId: string): Promise<void> {
    const startedAt = Date.now();
    branchLog.debug("branch.activate start", { chatId, branchId });
    await branchUtils.activateChatBranch(
      this.ctx.db,
      chatId,
      branchId,
      this.ctx.setCurrentRevision,
    );
    branchLog.debug("branch.activate done", {
      chatId,
      branchId,
      ms: Date.now() - startedAt,
    });
  }

}
