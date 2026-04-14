import { supabase } from "../config/db.js";

const noticeCache = [];

const isMissingTableError = (error) =>
  error?.code === "42P01" || /relation .*notices/i.test(error?.message || "");

const normalizeNotice = (notice) => ({
  id: notice.id,
  title: notice.title,
  message: notice.message,
  category: notice.category || "General",
  priority: notice.priority || "Normal",
  author: notice.author || "Admin",
  created_at: notice.created_at || new Date().toISOString(),
});

export const listNotices = async (req, reply) => {
  try {
    const { data, error } = await supabase
      .from("notices")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      if (isMissingTableError(error)) {
        return reply.send(
          [...noticeCache].sort(
            (left, right) => new Date(right.created_at) - new Date(left.created_at),
          ),
        );
      }

      throw error;
    }

    return reply.send((data || []).map(normalizeNotice));
  } catch (error) {
    console.log("LIST NOTICES ERROR:", error);
    return reply.code(500).send({ error: "Failed to load notices" });
  }
};

export const createNotice = async (req, reply) => {
  try {
    const {
      title,
      message,
      category = "General",
      priority = "Normal",
      author = "Admin",
    } = req.body || {};

    if (!title?.trim() || !message?.trim()) {
      return reply.code(400).send({ error: "Title and message are required" });
    }

    const payload = {
      title: title.trim(),
      message: message.trim(),
      category,
      priority,
      author,
    };

    const { data, error } = await supabase
      .from("notices")
      .insert(payload)
      .select("*")
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        const fallbackNotice = normalizeNotice({
          ...payload,
          id: `${Date.now()}`,
          created_at: new Date().toISOString(),
        });

        noticeCache.unshift(fallbackNotice);
        return reply.send({ success: true, notice: fallbackNotice, storage: "memory" });
      }

      throw error;
    }

    return reply.send({ success: true, notice: normalizeNotice(data), storage: "supabase" });
  } catch (error) {
    console.log("CREATE NOTICE ERROR:", error);
    return reply.code(500).send({ error: "Failed to create notice" });
  }
};
