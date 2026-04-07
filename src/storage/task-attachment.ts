import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { resolveWorkspaceRoot } from "../config.js";
import { nowUtcIso } from "../utils/time.js";
import { newTaskId } from "../utils/uuid.js";
import type { TaskAttachment, AttachmentUploadResult, AttachmentDownloadResult } from "../types.js";

/**
 * 附件存储路径结构：
 * <workspaceRoot>/task-attachments/<task_id>/<attachment_id>_<filename>
 * 元数据文件：<workspaceRoot>/task-attachments/<task_id>/.attachments.json
 */

/**
 * 获取附件存储根目录
 */
function getAttachmentsRoot(workspaceRoot?: string): string {
  const root = resolveWorkspaceRoot(workspaceRoot);
  return path.join(root, "task-attachments");
}

/**
 * 获取任务附件目录
 */
function getTaskAttachmentsDir(taskId: string, workspaceRoot?: string): string {
  return path.join(getAttachmentsRoot(workspaceRoot), taskId);
}

/**
 * 获取任务附件元数据文件路径
 */
function getAttachmentMetaPath(taskId: string, workspaceRoot?: string): string {
  return path.join(getTaskAttachmentsDir(taskId, workspaceRoot), ".attachments.json");
}

/**
 * 确保目录存在
 */
async function ensureDir(dir: string): Promise<void> {
  try {
    await fs.access(dir);
  } catch {
    await fs.mkdir(dir, { recursive: true });
  }
}

/**
 * 加载任务附件元数据
 */
async function loadAttachmentMeta(taskId: string, workspaceRoot?: string): Promise<TaskAttachment[]> {
  const metaPath = getAttachmentMetaPath(taskId, workspaceRoot);
  try {
    const content = await fs.readFile(metaPath, "utf8");
    return JSON.parse(content) as TaskAttachment[];
  } catch {
    return [];
  }
}

/**
 * 保存任务附件元数据
 */
async function saveAttachmentMeta(taskId: string, attachments: TaskAttachment[], workspaceRoot?: string): Promise<void> {
  const metaPath = getAttachmentMetaPath(taskId, workspaceRoot);
  await ensureDir(path.dirname(metaPath));
  await fs.writeFile(metaPath, JSON.stringify(attachments, null, 2), "utf8");
}

/**
 * 上传附件到任务
 * @param taskId 任务ID
 * @param filename 原始文件名
 * @param content 文件内容Buffer
 * @param uploadedBy 上传者标识
 * @param workspaceRoot 工作区根目录
 */
export async function uploadTaskAttachment(
  taskId: string,
  filename: string,
  content: Buffer,
  uploadedBy: string,
  workspaceRoot?: string
): Promise<AttachmentUploadResult> {
  try {
    // 生成附件ID
    const attachmentId = newTaskId();
    // 计算文件哈希
    const sha256 = crypto.createHash("sha256").update(content).digest("hex");
    // 构造附件对象
    const attachment: TaskAttachment = {
      attachment_id: attachmentId,
      task_id: taskId,
      filename,
      size: content.length,
      content_type: getContentType(filename),
      uploaded_by: uploadedBy,
      uploaded_at: nowUtcIso(),
      sha256_hash: sha256,
    };
    // 确保目录存在
    const taskDir = getTaskAttachmentsDir(taskId, workspaceRoot);
    await ensureDir(taskDir);
    // 保存文件
    const savedPath = path.join(taskDir, `${attachmentId}_${filename}`);
    await fs.writeFile(savedPath, content);
    // 更新元数据
    const attachments = await loadAttachmentMeta(taskId, workspaceRoot);
    attachments.push(attachment);
    await saveAttachmentMeta(taskId, attachments, workspaceRoot);
    return {
      ok: true,
      attachment,
      message: "附件上传成功",
      saved_path: savedPath,
    };
  } catch (e) {
    return {
      ok: false,
      message: `附件上传失败：${(e as Error).message}`,
    };
  }
}

/**
 * 下载任务附件
 * @param taskId 任务ID
 * @param attachmentIdOrFilename 附件ID或文件名
 * @param workspaceRoot 工作区根目录
 */
export async function downloadTaskAttachment(
  taskId: string,
  attachmentIdOrFilename: string,
  workspaceRoot?: string
): Promise<AttachmentDownloadResult> {
  try {
    const attachments = await loadAttachmentMeta(taskId, workspaceRoot);
    // 先按ID查找，再按文件名查找
    let attachment = attachments.find(a => a.attachment_id === attachmentIdOrFilename);
    if (!attachment) {
      attachment = attachments.find(a => a.filename === attachmentIdOrFilename);
    }
    if (!attachment) {
      return {
        ok: false,
        message: `未找到附件：${attachmentIdOrFilename}`,
      };
    }
    // 读取文件内容
    const filePath = path.join(
      getTaskAttachmentsDir(taskId, workspaceRoot),
      `${attachment.attachment_id}_${attachment.filename}`
    );
    const content = await fs.readFile(filePath);
    // 校验哈希
    if (attachment.sha256_hash) {
      const fileHash = crypto.createHash("sha256").update(content).digest("hex");
      if (fileHash !== attachment.sha256_hash) {
        return {
          ok: false,
          message: `附件 ${attachmentIdOrFilename} 已损坏，哈希不匹配`,
        };
      }
    }
    return {
      ok: true,
      message: "附件下载成功",
      content,
      attachment,
    };
  } catch (e) {
    return {
      ok: false,
      message: `附件下载失败：${(e as Error).message}`,
    };
  }
}

/**
 * 获取任务附件列表
 * @param taskId 任务ID
 * @param workspaceRoot 工作区根目录
 */
export async function listTaskAttachments(
  taskId: string,
  workspaceRoot?: string
): Promise<{ ok: boolean; attachments: TaskAttachment[]; message: string }> {
  try {
    const attachments = await loadAttachmentMeta(taskId, workspaceRoot);
    return {
      ok: true,
      attachments,
      message: `共 ${attachments.length} 个附件`,
    };
  } catch (e) {
    return {
      ok: false,
      attachments: [],
      message: `获取附件列表失败：${(e as Error).message}`,
    };
  }
}

/**
 * 删除任务附件
 * @param taskId 任务ID
 * @param attachmentId 附件ID
 * @param workspaceRoot 工作区根目录
 */
export async function deleteTaskAttachment(
  taskId: string,
  attachmentId: string,
  workspaceRoot?: string
): Promise<{ ok: boolean; message: string }> {
  try {
    const attachments = await loadAttachmentMeta(taskId, workspaceRoot);
    const idx = attachments.findIndex(a => a.attachment_id === attachmentId);
    if (idx < 0) {
      return {
        ok: false,
        message: `未找到附件：${attachmentId}`,
      };
    }
    const attachment = attachments[idx];
    // 删除文件
    const filePath = path.join(
      getTaskAttachmentsDir(taskId, workspaceRoot),
      `${attachment.attachment_id}_${attachment.filename}`
    );
    await fs.unlink(filePath);
    // 更新元数据
    const newAttachments = attachments.filter(a => a.attachment_id !== attachmentId);
    await saveAttachmentMeta(taskId, newAttachments, workspaceRoot);
    return {
      ok: true,
      message: `附件已删除：${attachment.filename}`,
    };
  } catch (e) {
    return {
      ok: false,
      message: `删除附件失败：${(e as Error).message}`,
    };
  }
}

/**
 * 根据文件名获取Content-Type
 */
function getContentType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const mimeMap: Record<string, string> = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".json": "application/json",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".csv": "text/csv",
    ".xml": "application/xml",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".ts": "application/typescript",
    ".py": "text/x-python",
    ".java": "text/x-java",
    ".go": "text/x-go",
    ".rs": "text/x-rust",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".zip": "application/zip",
    ".rar": "application/vnd.rar",
    ".7z": "application/x-7z-compressed",
    ".tar": "application/x-tar",
    ".gz": "application/gzip",
  };
  return mimeMap[ext] || "application/octet-stream";
}
