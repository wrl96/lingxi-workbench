"use strict";

// The picker and the multipart endpoint apply the same limits to the whole comment.
const CommentAttachments = (() => {
  const maxBytes = 20 * 1024 * 1024;
  function validate(files) {
    if (!files.length) return { message: "请选择附件" };
    if (files.length > 10) return { message: "每条评论最多 10 个附件" };
    let total = 0;
    for (const file of files) {
      if (!(file instanceof File) || !file.size) return { message: "请选择非空附件" };
      const name = file.name.trim();
      if (!name || name.length > 180 || /[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) || [".", ".."].includes(name)) {
        return { message: "附件名称无效或超过 180 字" };
      }
      total += file.size;
    }
    if (total > maxBytes) return { message: "附件合计不能超过 20 MB", status: 413 };
    return null;
  }
  return { maxBytes, validate };
})();

if (typeof module !== "undefined") module.exports = CommentAttachments;
