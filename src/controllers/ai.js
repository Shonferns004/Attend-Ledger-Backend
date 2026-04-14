import { supabase } from "../config/db.js";

const SUBJECT_NAMES = {
  1: "Maths",
  2: "Physics",
  3: "Blockchain",
  4: "Cloud Computing",
};

const HIDDEN_SUBJECT_IDS = new Set([101]);

const isVisibleSubjectId = (subjectId) => {
  const numeric = Number(subjectId);
  return Number.isFinite(numeric) && numeric > 0 && !HIDDEN_SUBJECT_IDS.has(numeric);
};

const getSubjectName = (subjectId) =>
  SUBJECT_NAMES[Number(subjectId)] || `Subject ${subjectId}`;

const normalizeSubjectName = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || null;
};

const buildSubjectNameMap = async () => {
  const map = new Map();

  Object.entries(SUBJECT_NAMES).forEach(([id, name]) => {
    map.set(Number(id), name);
  });

  try {
    const { data, error } = await supabase
      .from("subject_catalog")
      .select("id, name, is_active");

    if (!error) {
      (data || [])
        .filter((item) => item.is_active !== false)
        .filter((item) => isVisibleSubjectId(item.id))
        .forEach((item) => {
          const normalizedName = normalizeSubjectName(item.name);
          if (normalizedName) {
            map.set(Number(item.id), normalizedName);
          }
        });
    }
  } catch {
    // Ignore subject catalog lookup failures for chat.
  }

  return map;
};

const percentageFor = (attended, total) =>
  total === 0 ? 0 : Number(((attended / total) * 100).toFixed(2));

const neededForSeventyFive = (attended, total) => {
  const needed = Math.ceil((0.75 * total - attended) / 0.25);
  return needed > 0 ? needed : 0;
};

const safeBunks = (attended, total) => {
  const skips = Math.floor((attended - 0.75 * total) / 0.75);
  return skips > 0 ? skips : 0;
};

const getStatusLabel = (percentage) => {
  if (percentage > 80) {
    return "SAFE";
  }

  if (percentage >= 75) {
    return "WARNING";
  }

  return "CRITICAL";
};

const formatSubjectLine = (subject) => {
  const status = getStatusLabel(subject.percentage);

  return [
    `${subject.subjectName}: ${subject.attended}/${subject.total} (${subject.percentage}%)`,
    `Status: ${status}`,
    `Needed for 75%: ${subject.needed}`,
    `Safe bunks: ${subject.canSkip}`,
  ].join("\n");
};

const answerFromStats = (message, overall, subjects) => {
  const query = message.toLowerCase();
  const riskySubjects = subjects.filter((subject) => subject.percentage < 75);
  const warningSubjects = subjects.filter(
    (subject) => subject.percentage >= 75 && subject.percentage <= 80,
  );
  const safestSubject = [...subjects].sort((left, right) => right.canSkip - left.canSkip)[0];
  const weakestSubject = [...subjects].sort((left, right) => left.percentage - right.percentage)[0];

  if (query.includes("below 75") || query.includes("low attendance") || query.includes("risky")) {
    if (riskySubjects.length === 0) {
      return [
        `You are currently above 75% in every tracked subject.`,
        warningSubjects.length
          ? `Still watch ${warningSubjects.map((subject) => subject.subjectName).join(", ")} because they are close to the limit.`
          : `Right now your attendance looks stable across the board.`,
      ].join("\n\n");
    }

    return [
      `These subjects are below 75% right now:`,
      riskySubjects.map(formatSubjectLine).join("\n\n"),
      `Priority: attend these subjects before taking any more bunks.`,
    ].join("\n\n");
  }

  if (
    query.includes("skip") ||
    query.includes("bunk") ||
    query.includes("safe to miss") ||
    query.includes("miss class")
  ) {
    const nextOverallSkip = percentageFor(overall.attended, overall.total + 1);

    return [
      `Overall attendance: ${overall.attended}/${overall.total} (${overall.percentage}%)`,
      `If you skip your next class, your overall goes to ${nextOverallSkip.toFixed(2)}%.`,
      safestSubject
        ? `${safestSubject.subjectName} gives you the most flexibility right now with ${safestSubject.canSkip} safe bunks.`
        : `There is not enough attendance history yet to recommend safe bunks.`,
      weakestSubject && weakestSubject.percentage < 75
        ? `Do not skip ${weakestSubject.subjectName} right now. You need ${weakestSubject.needed} more attended classes there to recover to 75%.`
        : `You are safer in subjects where your percentage is already above 80%.`,
    ].join("\n\n");
  }

  if (
    query.includes("next lecture") ||
    query.includes("what happens if i miss") ||
    query.includes("if i miss")
  ) {
    const nextOverallSkip = percentageFor(overall.attended, overall.total + 1);
    const nextOverallAttend = percentageFor(overall.attended + 1, overall.total + 1);

    return [
      `If you miss your next lecture, your overall attendance becomes ${nextOverallSkip.toFixed(2)}%.`,
      `If you attend your next lecture instead, your overall becomes ${nextOverallAttend.toFixed(2)}%.`,
      weakestSubject
        ? `${weakestSubject.subjectName} is your highest-risk subject at ${weakestSubject.percentage}%.`
        : `No subject data is available yet.`,
    ].join("\n\n");
  }

  if (
    query.includes("summary") ||
    query.includes("overall") ||
    query.includes("attendance")
  ) {
    return [
      `Overall attendance: ${overall.attended}/${overall.total} (${overall.percentage}%)`,
      `Overall status: ${getStatusLabel(overall.percentage)}`,
      subjects.map(formatSubjectLine).join("\n\n"),
    ].join("\n\n");
  }

  const focusSubject = subjects.find((subject) =>
    query.includes(subject.subjectName.toLowerCase()),
  );

  if (focusSubject) {
    const afterSkip = percentageFor(focusSubject.attended, focusSubject.total + 1);
    const afterAttendThree = percentageFor(
      focusSubject.attended + 3,
      focusSubject.total + 3,
    );

    return [
      formatSubjectLine(focusSubject),
      `If you skip the next ${focusSubject.subjectName} lecture, that subject drops to ${afterSkip.toFixed(2)}%.`,
      `If you attend the next 3 ${focusSubject.subjectName} lectures, it improves to ${afterAttendThree.toFixed(2)}%.`,
    ].join("\n\n");
  }

  return [
    `Overall attendance: ${overall.attended}/${overall.total} (${overall.percentage}%)`,
    weakestSubject
      ? `Your biggest risk right now is ${weakestSubject.subjectName} at ${weakestSubject.percentage}%.`
      : `There is not enough attendance history yet.`,
    safestSubject
      ? `Your safest subject right now is ${safestSubject.subjectName} with ${safestSubject.canSkip} safe bunks.`
      : `Safe-bunk guidance will appear after more attendance records are available.`,
    `Ask me about low subjects, safe bunks, next-lecture impact, or a specific subject name.`,
  ].join("\n\n");
};

const buildExternalPrompt = (message, overall, subjects) => {
  const subjectSummary = subjects
    .map(
      (subject) =>
        `${subject.subjectName}: attended ${subject.attended}/${subject.total}, percentage ${subject.percentage}%, needed ${subject.needed}, safe bunks ${subject.canSkip}`,
    )
    .join("\n");

  return [
    "You are an attendance advisor for a college attendance app.",
    "Use only the provided stats. Do not invent marks, sessions, or percentages.",
    "Keep the answer direct, practical, and short.",
    `Overall: ${overall.attended}/${overall.total} (${overall.percentage}%)`,
    `Subjects:\n${subjectSummary}`,
    `Student question: ${message}`,
  ].join("\n\n");
};

export const aiChat = async (req, reply) => {
  try {
    const message = req.body?.message?.trim?.();
    const requestWallet = req.body?.wallet;
    const tokenWallet = req.user?.wallet;
    const wallet = (requestWallet || tokenWallet || "").toLowerCase();

    if (!message) {
      return reply.code(400).send({ error: "Message is required" });
    }

    if (!wallet || !wallet.startsWith("0x")) {
      return reply.code(400).send({ error: "Valid wallet is required" });
    }

    const [
      { data: sessions, error: sessionError },
      { data: attendance, error: attendanceError },
      subjectNameMap,
    ] = await Promise.all([
        supabase.from("lecture_sessions").select("id, subject_id"),
        supabase
          .from("attendance_records")
          .select("session_id, subject_id")
          .eq("wallet", wallet),
        buildSubjectNameMap(),
      ]);

    if (sessionError) throw sessionError;
    if (attendanceError) throw attendanceError;

    const sessionList = (sessions || []).filter((session) =>
      isVisibleSubjectId(session.subject_id),
    );
    const visibleSessionIds = new Set(sessionList.map((session) => session.id));
    const attendanceList = (attendance || []).filter(
      (entry) =>
        isVisibleSubjectId(entry.subject_id) &&
        visibleSessionIds.has(entry.session_id),
    );

    if (sessionList.length === 0) {
      return reply.send({
        reply:
          "No attendance sessions are available yet. Once lectures are recorded, I can help you plan your attendance.",
      });
    }

    const subjectTotals = new Map();
    const subjectAttended = new Map();

    sessionList.forEach((session) => {
      const subjectId = Number(session.subject_id);
      subjectTotals.set(subjectId, (subjectTotals.get(subjectId) || 0) + 1);
    });

    attendanceList.forEach((entry) => {
      const subjectId = Number(entry.subject_id);
      subjectAttended.set(subjectId, (subjectAttended.get(subjectId) || 0) + 1);
    });

    const subjects = [...subjectTotals.keys()]
      .sort((left, right) => left - right)
      .map((subjectId) => {
        const total = subjectTotals.get(subjectId) || 0;
        const attended = subjectAttended.get(subjectId) || 0;
        const percentage = percentageFor(attended, total);

        return {
          subjectId,
          subjectName: subjectNameMap.get(subjectId) || getSubjectName(subjectId),
          total,
          attended,
          percentage,
          needed: neededForSeventyFive(attended, total),
          canSkip: safeBunks(attended, total),
        };
      });

    const overall = {
      total: sessionList.length,
      attended: attendanceList.length,
      percentage: percentageFor(attendanceList.length, sessionList.length),
    };

    let replyText = answerFromStats(message, overall, subjects);

    if (process.env.GROQ_API_KEY) {
      try {
        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "llama-3.1-8b-instant",
            temperature: 0.2,
            messages: [
              {
                role: "system",
                content: buildExternalPrompt(message, overall, subjects),
              },
              { role: "user", content: message },
            ],
          }),
        });

        if (response.ok) {
          const data = await response.json();
          const modelReply = data?.choices?.[0]?.message?.content?.trim?.();

          if (modelReply) {
            replyText = modelReply;
          }
        }
      } catch (err) {
        console.log("AI FALLBACK IN USE:", err?.message || err);
      }
    }

    return reply.send({ reply: replyText });
  } catch (err) {
    console.error("AI CHAT ERROR:", err);
    return reply.code(500).send({ error: "AI failed" });
  }
};
