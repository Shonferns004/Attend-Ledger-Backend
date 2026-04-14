import { ethers } from "ethers";
import crypto from "crypto";
import "dotenv/config";
import { supabase } from "../config/db.js";
import contract, {
  isContractAvailable,
  readContract,
} from "../service/block-chain.js";
import { getDistance } from "../util/distance.js";

const sessions = {};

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
  SUBJECT_NAMES[Number(subjectId)] || "Unknown Subject";

const normalizeSubjectName = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || null;
};

const isGraceTxHash = (txHash) =>
  typeof txHash === "string" && txHash.startsWith("grace-approved:");

const getDefaultSubjectIds = () =>
  Object.keys(SUBJECT_NAMES).map((subjectId) => Number(subjectId));

const getSubjectCatalog = async () => {
  try {
    const { data, error } = await supabase
      .from("subject_catalog")
      .select("id, name, is_active");

    if (error) {
      throw error;
    }

    return (data || [])
      .filter((item) => item.is_active !== false)
      .filter((item) => isVisibleSubjectId(item.id))
      .filter((item) => normalizeSubjectName(item.name))
      .map((item) => ({
        id: Number(item.id),
        name: normalizeSubjectName(item.name),
      }));
  } catch {
    return [];
  }
};

const buildSubjectNameMap = async () => {
  const catalog = await getSubjectCatalog();
  const map = new Map();

  Object.entries(SUBJECT_NAMES).forEach(([id, name]) => {
    map.set(Number(id), name);
  });

  catalog.forEach((item) => {
    const normalizedName = normalizeSubjectName(item.name);
    if (normalizedName) {
      map.set(Number(item.id), normalizedName);
    }
  });

  return map;
};

const getFallbackSubjects = async () => {
  const { data, error } = await supabase
    .from("lecture_sessions")
    .select("subject_id");

  if (error) {
    throw error;
  }

  return [...new Set((data || []).map((item) => Number(item.subject_id)))]
    .filter((subjectId) => isVisibleSubjectId(subjectId))
    .sort((left, right) => left - right);
};

const getSubjectIds = async () => {
  const knownSubjects = new Set(getDefaultSubjectIds());

  try {
    const subjects = await readContract("getAllSubjects");
    subjects.forEach((subject) => knownSubjects.add(Number(subject)));
  } catch {
    // Ignore contract read errors and fall back to persisted/default subjects.
  }

  try {
    const fallbackSubjects = await getFallbackSubjects();
    fallbackSubjects.forEach((subject) => knownSubjects.add(Number(subject)));
  } catch {
    // Ignore fallback read errors so teachers still see the default subject list.
  }

  try {
    const catalog = await getSubjectCatalog();
    catalog.forEach((item) => knownSubjects.add(Number(item.id)));
  } catch {
    // Ignore subject catalog errors and fall back to defaults/blockchain state.
  }

  return [...knownSubjects]
    .filter((subjectId) => isVisibleSubjectId(subjectId))
    .sort((left, right) => left - right);
};

export const startSession = async (req, reply) => {
  try {
    let { subjectId, lat, lon } = req.body;
    subjectId = Number(subjectId);

    if (!(await isContractAvailable())) {
      throw new Error(
        "Attendance contract is unavailable. Check RPC_URL and CONTRACT_ADDRESS.",
      );
    }

    const sessionId = Date.now();
    const challenge = crypto.randomBytes(16).toString("hex");

    sessions[sessionId] = {
      subjectId,
      challenge,
      expires: Date.now() + 60000,
    };

    try {
      const tx1 = await contract.createSubject(subjectId);
      await tx1.wait();
    } catch {
      // Subject may already exist on-chain.
    }

    const tx2 = await contract.createSession(subjectId, sessionId);
    await tx2.wait();

    const { error } = await supabase.from("lecture_sessions").insert({
      id: sessionId,
      subject_id: subjectId,
      lat,
      lon,
    });

    if (error) throw error;

    return {
      subjectId,
      subjectName: getSubjectName(subjectId),
      sessionId,
      challenge,
      expires: sessions[sessionId].expires,
    };
  } catch (error) {
    console.error("START SESSION ERROR:", error);
    return reply.code(500).send({ error: error.message });
  }
};

export const registerStudent = async (req) => {
  const { name, roll, email, pid, wallet, password } = req.body;

  const { error } = await supabase.from("students").upsert({
    name,
    roll,
    pid,
    email,
    password: password || null,
    wallet: wallet?.toLowerCase?.() || wallet || null,
  });

  if (error) return { success: false, error: error.message };

  return { success: true };
};

export const submitAttendance = async (req, reply) => {
  let { subjectId, sessionId, signature, lat, lng } = req.body;

  subjectId = Number(subjectId);
  sessionId = Number(sessionId);

  const { data: dbsession, error: dbError } = await supabase
    .from("lecture_sessions")
    .select("*")
    .eq("id", sessionId)
    .single();

  if (dbError || !dbsession) {
    return reply.send({ error: "Invalid session" });
  }

  const distance = getDistance(
    Number(dbsession.lat),
    Number(dbsession.lon),
    Number(lat),
    Number(lng),
  );

  if (distance > 150) {
    return reply.send({
      error: "You are outside the classroom range",
    });
  }

  const session = sessions[sessionId];

  if (!session) {
    return { success: false, error: "Invalid session" };
  }

  if (Date.now() > session.expires) {
    return { success: false, error: "QR expired" };
  }

  try {
    if (!(await isContractAvailable())) {
      return {
        success: false,
        error: "Attendance contract is unavailable. Check server blockchain config.",
      };
    }

    const message = `ATTEND-${sessionId}-${session.challenge}`;
    const studentAddress = ethers.verifyMessage(message, signature);
    const proof = ethers.keccak256(ethers.toUtf8Bytes(signature));

    const tx = await contract.mark(studentAddress, subjectId, sessionId, proof);
    await tx.wait();

    const { error } = await supabase.from("attendance_records").insert({
      subject_id: subjectId,
      session_id: sessionId,
      wallet: studentAddress.toLowerCase(),
      tx_hash: tx.hash,
    });

    if (error) throw error;

    return {
      success: true,
      student: studentAddress,
      txHash: tx.hash,
      distance,
      subjectName: getSubjectName(subjectId),
    };
  } catch (err) {
    console.log(err);
    return { success: false, error: "Invalid signature" };
  }
};

export const getMyAttendance = async (req, reply) => {
  try {
    const wallet = req.params.wallet.toLowerCase();
    const subjectNameMap = await buildSubjectNameMap();

    const { data: subjectsData, error: subjectErr } = await supabase
      .from("lecture_sessions")
      .select("subject_id");

    if (subjectErr) throw subjectErr;

    if (!subjectsData || subjectsData.length === 0) {
      return [];
    }

    const uniqueSubjects = [...new Set(subjectsData.map((s) => s.subject_id))]
      .map((subjectId) => Number(subjectId))
      .filter((subjectId) => isVisibleSubjectId(subjectId));
    const result = [];

    for (const subjectId of uniqueSubjects) {
      const { data: conducted, error: conductedErr } = await supabase
        .from("lecture_sessions")
        .select("id")
        .eq("subject_id", subjectId);

      if (conductedErr) throw conductedErr;

      const total = conducted ? conducted.length : 0;

      const { data: attendedData, error: attendedErr } = await supabase
        .from("attendance_records")
        .select("session_id")
        .eq("subject_id", subjectId)
        .eq("wallet", wallet);

      if (attendedErr) throw attendedErr;

      const attended = attendedData ? attendedData.length : 0;
      const percentage =
        total === 0 ? 0 : Number(((attended / total) * 100).toFixed(2));

      result.push({
        subjectId,
        subjectName: subjectNameMap.get(subjectId) || getSubjectName(subjectId),
        attended,
        total,
        percentage,
      });
    }

    return result;
  } catch (err) {
    console.error("MY ATTENDANCE ERROR:", err);
    return reply.code(500).send({
      error: "Server error calculating attendance",
    });
  }
};

export const getStudentsList = async (req, reply) => {
  try {
    const { data: students, error: studErr } = await supabase
      .from("students")
      .select("name, roll, wallet, pid");

    if (studErr) throw studErr;

    const { data: sessionsData, error: sessErr } = await supabase
      .from("lecture_sessions")
      .select("id, subject_id");

    if (sessErr) throw sessErr;

    const { data: attendanceData, error: attErr } = await supabase
      .from("attendance_records")
      .select("wallet, session_id");

    if (attErr) throw attErr;

    const visibleSessionIds = new Set(
      (sessionsData || [])
        .filter((session) => isVisibleSubjectId(session.subject_id))
        .map((session) => session.id),
    );
    const totalLectures = visibleSessionIds.size;
    const attendanceByWallet = new Map();

    (attendanceData || []).forEach((entry) => {
      const wallet = entry.wallet?.toLowerCase?.();

      if (!wallet || !visibleSessionIds.has(entry.session_id)) {
        return;
      }

      const current = attendanceByWallet.get(wallet) || new Set();
      current.add(entry.session_id);
      attendanceByWallet.set(wallet, current);
    });

    const result = [];

    for (const student of students) {
      const walletKey = student.wallet?.toLowerCase?.() || "";
      const attended = attendanceByWallet.get(walletKey)?.size || 0;
      const percentage =
        totalLectures === 0
          ? 0
          : Number(((attended / totalLectures) * 100).toFixed(2));

      result.push({
        name: student.name,
        roll: student.roll,
        wallet: student.wallet,
        pid: student.pid,
        attended,
        total: totalLectures,
        percentage,
      });
    }

    result.sort((a, b) => a.percentage - b.percentage);
    return result;
  } catch (err) {
    console.log("ADMIN RANK ERROR:", err);
    return reply.code(500).send({ error: "Failed to generate ranking" });
  }
};

export const getOverllAttendance = async (req, reply) => {
  try {
    const wallet = req.params.wallet.toLowerCase();

    const { data: sessionsData, error: sessErr } = await supabase
      .from("lecture_sessions")
      .select("id, subject_id");

    if (sessErr) throw sessErr;

    const visibleSessionIds = new Set(
      (sessionsData || [])
        .filter((session) => isVisibleSubjectId(session.subject_id))
        .map((session) => session.id),
    );
    const totalLectures = visibleSessionIds.size;

    const { data: attendedData, error: attErr } = await supabase
      .from("attendance_records")
      .select("session_id")
      .eq("wallet", wallet);

    if (attErr) throw attErr;

    const attendedLectures = (attendedData || []).filter((entry) =>
      visibleSessionIds.has(entry.session_id),
    ).length;
    const percentage =
      totalLectures === 0
        ? 0
        : Number(((attendedLectures / totalLectures) * 100).toFixed(2));

    return {
      attendedLectures,
      totalLectures,
      percentage,
    };
  } catch (err) {
    console.error("OVERALL ATTENDANCE ERROR:", err);
    return reply
      .code(500)
      .send({ error: "Failed to compute overall attendance" });
  }
};

export const addAttendance = async (req) => {
  try {
    const sessionId = Number(req.params.sessionId);
    const subjectId = Number(req.params.subjectId);

    let students = [];

    try {
      students = await readContract("getStudents", subjectId, sessionId);
    } catch {
      const { data: attendanceRows = [] } = await supabase
        .from("attendance_records")
        .select("wallet")
        .eq("subject_id", subjectId)
        .eq("session_id", sessionId);

      students = attendanceRows
        .map((entry) => entry.wallet)
        .filter(Boolean);
    }

    const wallets = students.map((student) => student.toLowerCase());
    const { data = [] } =
      wallets.length === 0
        ? { data: [] }
        : await supabase.from("students").select("*").in("wallet", wallets);

    const mapped = students.map((addr) => {
      const info = data.find((student) => student.wallet === addr.toLowerCase());

      if (!info) {
        return {
          name: "Unregistered",
          roll: "-",
          wallet: addr,
        };
      }

      return info;
    });

    return {
      sessionId,
      subjectId,
      subjectName: getSubjectName(subjectId),
      students: mapped,
      count: mapped.length,
    };
  } catch {
    return { students: [], count: 0 };
  }
};

export const getStudentStatus = async (req) => {
  const subjectId = Number(req.params.subjectId);
  const wallet = req.params.wallet.toLowerCase();

  if (!isVisibleSubjectId(subjectId)) {
    return { attended: 0, total: 0, percentage: 0 };
  }

  const { data = [] } = await supabase
    .from("attendance_records")
    .select("session_id")
    .eq("subject_id", subjectId);

  const total = new Set(data.map((entry) => entry.session_id)).size;

  const { count } = await supabase
    .from("attendance_records")
    .select("*", { count: "exact", head: true })
    .eq("subject_id", subjectId)
    .eq("wallet", wallet);

  const attended = count || 0;
  const percentage =
    total === 0 ? 0 : Number(((attended / total) * 100).toFixed(2));

  return { attended, total, percentage };
};

export const getSubjects = async (req, reply) => {
  try {
    const [subjects, subjectNameMap] = await Promise.all([
      getSubjectIds(),
      buildSubjectNameMap(),
    ]);

    return subjects.map((id) => ({
      id: Number(id),
      name: subjectNameMap.get(Number(id)) || getSubjectName(id),
    }));
  } catch (err) {
    console.log(err);
    return reply.code(500).send({ error: "Failed to fetch subjects" });
  }
};

export const getTeacherSessionHistory = async (req, reply) => {
  try {
    const subjectNameMap = await buildSubjectNameMap();
    const { data, error } = await supabase
      .from("lecture_sessions")
      .select("id, subject_id, created_at")
      .order("created_at", { ascending: false })
      .limit(12);

    if (error) throw error;

    const visibleSessions = (data || []).filter((session) =>
      isVisibleSubjectId(session.subject_id),
    );
    const sessionIds = visibleSessions.map((session) => session.id);
    const { data: attendanceRecords, error: attendanceError } =
      sessionIds.length === 0
        ? { data: [], error: null }
        : await supabase
            .from("attendance_records")
            .select("session_id")
            .in("session_id", sessionIds);

    if (attendanceError) throw attendanceError;

    return visibleSessions.map((session) => ({
      sessionId: session.id,
      subjectId: session.subject_id,
      subjectName:
        subjectNameMap.get(Number(session.subject_id)) ||
        getSubjectName(session.subject_id),
      createdAt: session.created_at,
      attendees: (attendanceRecords || []).filter(
        (record) => record.session_id === session.id,
      ).length,
    }));
  } catch (err) {
    console.log("SESSION HISTORY ERROR:", err);
    return reply.code(500).send({ error: "Failed to load session history" });
  }
};

export const getBlockchainOverview = async (req, reply) => {
  try {
    const [subjects, sessionsData, attendanceData, subjectNameMap] = await Promise.all([
      getSubjectIds(),
      supabase.from("lecture_sessions").select("id, subject_id, created_at"),
      supabase
        .from("attendance_records")
        .select("wallet, subject_id, tx_hash, session_id"),
      buildSubjectNameMap(),
    ]);

    if (sessionsData.error) throw sessionsData.error;
    if (attendanceData.error) throw attendanceData.error;

    const sessionsList = (sessionsData.data || []).filter((session) =>
      isVisibleSubjectId(session.subject_id),
    );
    const visibleSessionIds = new Set(sessionsList.map((session) => session.id));
    const attendanceList = (attendanceData.data || []).filter(
      (entry) =>
        isVisibleSubjectId(entry.subject_id) &&
        visibleSessionIds.has(entry.session_id),
    );
    const uniqueWallets = new Set(
      attendanceList.map((entry) => entry.wallet?.toLowerCase()).filter(Boolean),
    );

    return {
      totals: {
        subjects: subjects.length,
        sessions: sessionsList.length,
        attendanceMarks: attendanceList.length,
        uniqueWallets: uniqueWallets.size,
      },
      subjects: subjects.map((subject) => {
        const subjectId = Number(subject);
        const subjectSessions = sessionsList.filter(
          (session) => Number(session.subject_id) === subjectId,
        );
        const subjectAttendance = attendanceList.filter(
          (entry) => Number(entry.subject_id) === subjectId,
        );

        return {
          subjectId,
          subjectName: subjectNameMap.get(subjectId) || getSubjectName(subjectId),
          sessions: subjectSessions.length,
          marks: subjectAttendance.length,
        };
      }),
      recentTransactions: attendanceList
        .filter((entry) => entry.tx_hash)
        .slice(-8)
        .reverse(),
    };
  } catch (err) {
    console.log("BLOCKCHAIN OVERVIEW ERROR:", err);
    return reply.code(500).send({ error: "Failed to load blockchain overview" });
  }
};

export const createSubjectCatalogEntry = async (req, reply) => {
  try {
    const subjectId = Number(req.body?.id);
    const name = normalizeSubjectName(req.body?.name);

    if (!isVisibleSubjectId(subjectId) || !name) {
      return reply.code(400).send({ error: "Subject id and name are required" });
    }

    if (!(await isContractAvailable())) {
      return reply.code(400).send({
        error: "Attendance contract is unavailable. Unable to create a blockchain subject right now.",
      });
    }

    try {
      const tx = await contract.createSubject(subjectId);
      await tx.wait();
    } catch (err) {
      const message = err?.reason || err?.message || "";
      if (!String(message).toLowerCase().includes("subject already exists")) {
        throw err;
      }
    }

    const { data, error } = await supabase
      .from("subject_catalog")
      .upsert(
        {
          id: subjectId,
          name,
          is_active: true,
        },
        { onConflict: "id" },
      )
      .select("id, name, is_active")
      .single();

    if (error) {
      throw error;
    }

    return reply.send({
      success: true,
      subject: {
        id: Number(data.id),
        name: data.name,
      },
    });
  } catch (err) {
    console.log("CREATE SUBJECT ERROR:", err);
    return reply.code(500).send({ error: "Failed to create subject" });
  }
};

export const createGraceRequest = async (req, reply) => {
  try {
    const studentId = req.user?.id;
    let { subjectId, sessionId, reason } = req.body || {};

    subjectId = Number(subjectId);
    sessionId = sessionId ? Number(sessionId) : null;
    reason = typeof reason === "string" ? reason.trim() : "";

    if (!studentId || !subjectId) {
      return reply.code(400).send({ error: "Subject is required" });
    }

    const { data: student, error: studentError } = await supabase
      .from("students")
      .select("id, wallet, name, pid")
      .eq("id", studentId)
      .single();

    if (studentError || !student) {
      return reply.code(404).send({ error: "Student not found" });
    }

    if (!student.wallet) {
      return reply.code(400).send({ error: "Wallet not registered for this student" });
    }

    if (sessionId) {
      const { data: session, error: sessionError } = await supabase
        .from("lecture_sessions")
        .select("id, subject_id")
        .eq("id", sessionId)
        .single();

      if (sessionError || !session || Number(session.subject_id) !== subjectId) {
        return reply.code(400).send({ error: "Invalid lecture session selected" });
      }

      const { data: existingAttendance } = await supabase
        .from("attendance_records")
        .select("session_id")
        .eq("wallet", student.wallet.toLowerCase())
        .eq("session_id", sessionId)
        .maybeSingle();

      if (existingAttendance) {
        return reply.code(400).send({ error: "Attendance already exists for this lecture" });
      }
    }

    const duplicateQuery = supabase
      .from("grace_requests")
      .select("id")
      .eq("student_id", studentId)
      .eq("subject_id", subjectId)
      .in("status", ["pending", "approved"]);

    const { data: duplicate, error: duplicateError } = sessionId
      ? await duplicateQuery.eq("session_id", sessionId).maybeSingle()
      : await duplicateQuery.is("session_id", null).maybeSingle();

    if (duplicateError && duplicateError.code !== "PGRST116") {
      throw duplicateError;
    }

    if (duplicate) {
      return reply.code(400).send({
        error: sessionId
          ? "A grace request already exists for this lecture"
          : "A subject grace request is already pending or approved",
      });
    }

    const { data, error } = await supabase
      .from("grace_requests")
      .insert({
        student_id: studentId,
        wallet: student.wallet.toLowerCase(),
        subject_id: subjectId,
        session_id: sessionId,
        reason: reason || null,
        status: "pending",
      })
      .select("id, student_id, wallet, subject_id, session_id, reason, status, created_at")
      .single();

    if (error) throw error;

    return reply.send({
      success: true,
      request: {
        ...data,
        subjectName: getSubjectName(subjectId),
      },
    });
  } catch (err) {
    console.log("CREATE GRACE REQUEST ERROR:", err);
    return reply.code(500).send({ error: "Failed to create grace request" });
  }
};

export const getMyGraceRequests = async (req, reply) => {
  try {
    const studentId = req.user?.id;
    const subjectId = req.query?.subjectId ? Number(req.query.subjectId) : null;

    if (!studentId) {
      return reply.code(401).send({ error: "Unauthorized" });
    }

    let query = supabase
      .from("grace_requests")
      .select(
        "id, student_id, wallet, subject_id, session_id, resolved_session_id, reason, status, review_note, created_at, reviewed_at",
      )
      .eq("student_id", studentId)
      .order("created_at", { ascending: false });

    if (subjectId) {
      query = query.eq("subject_id", subjectId);
    }

    const { data, error } = await query;

    if (error) throw error;

    return reply.send(
      (data || []).map((item) => ({
        ...item,
        subjectName: getSubjectName(item.subject_id),
      })),
    );
  } catch (err) {
    console.log("MY GRACE REQUESTS ERROR:", err);
    return reply.code(500).send({ error: "Failed to load grace requests" });
  }
};

export const getGraceRequestsForAdmin = async (req, reply) => {
  try {
    const { data: requests, error } = await supabase
      .from("grace_requests")
      .select(
        "id, student_id, wallet, subject_id, session_id, resolved_session_id, reason, status, review_note, created_at, reviewed_at",
      )
      .order("created_at", { ascending: false });

    if (error) throw error;

    const studentIds = [...new Set((requests || []).map((item) => item.student_id).filter(Boolean))];
    const { data: students, error: studentError } =
      studentIds.length === 0
        ? { data: [], error: null }
        : await supabase
            .from("students")
            .select("id, name, pid, roll")
            .in("id", studentIds);

    if (studentError) throw studentError;

    return reply.send(
      (requests || []).map((item) => {
        const student = (students || []).find((entry) => entry.id === item.student_id);

        return {
          ...item,
          subjectName: getSubjectName(item.subject_id),
          studentName: student?.name || "Unknown Student",
          pid: student?.pid || "-",
          roll: student?.roll || "-",
        };
      }),
    );
  } catch (err) {
    console.log("ADMIN GRACE REQUESTS ERROR:", err);
    return reply.code(500).send({ error: "Failed to load grace requests" });
  }
};

export const reviewGraceRequest = async (req, reply) => {
  try {
    const requestId = req.params.id;
    const status = req.body?.status;
    const reviewNote =
      typeof req.body?.reviewNote === "string" ? req.body.reviewNote.trim() : null;

    if (!["approved", "rejected"].includes(status)) {
      return reply.code(400).send({ error: "Invalid review status" });
    }

    const { data: requestItem, error: requestError } = await supabase
      .from("grace_requests")
      .select(
        "id, student_id, wallet, subject_id, session_id, resolved_session_id, reason, status",
      )
      .eq("id", requestId)
      .single();

    if (requestError || !requestItem) {
      return reply.code(404).send({ error: "Grace request not found" });
    }

    if (requestItem.status !== "pending") {
      return reply.code(400).send({ error: "This grace request was already reviewed" });
    }

    let resolvedSessionId = requestItem.session_id || null;

    if (status === "approved") {
      if (!resolvedSessionId) {
        const [{ data: sessionsData, error: sessionsError }, { data: attendanceData, error: attendanceError }] =
          await Promise.all([
            supabase
              .from("lecture_sessions")
              .select("id, created_at")
              .eq("subject_id", requestItem.subject_id)
              .order("created_at", { ascending: true }),
            supabase
              .from("attendance_records")
              .select("session_id")
              .eq("subject_id", requestItem.subject_id)
              .eq("wallet", requestItem.wallet),
          ]);

        if (sessionsError) throw sessionsError;
        if (attendanceError) throw attendanceError;

        const attendedSessionIds = new Set(
          (attendanceData || []).map((item) => Number(item.session_id)),
        );

        const targetSession = (sessionsData || []).find(
          (session) => !attendedSessionIds.has(Number(session.id)),
        );

        if (!targetSession) {
          return reply.code(400).send({
            error: "No absent lecture is available for subject grace approval",
          });
        }

        resolvedSessionId = Number(targetSession.id);
      }

      const { data: existingAttendance } = await supabase
        .from("attendance_records")
        .select("session_id")
        .eq("wallet", requestItem.wallet)
        .eq("session_id", resolvedSessionId)
        .maybeSingle();

      if (!existingAttendance) {
        const { error: insertError } = await supabase.from("attendance_records").insert({
          subject_id: requestItem.subject_id,
          session_id: resolvedSessionId,
          wallet: requestItem.wallet,
          tx_hash: `grace-approved:${requestItem.id}`,
        });

        if (insertError) throw insertError;
      }
    }

    const { data: updated, error: updateError } = await supabase
      .from("grace_requests")
      .update({
        status,
        review_note: reviewNote,
        reviewed_at: new Date().toISOString(),
        resolved_session_id: resolvedSessionId,
      })
      .eq("id", requestId)
      .select(
        "id, student_id, wallet, subject_id, session_id, resolved_session_id, reason, status, review_note, created_at, reviewed_at",
      )
      .single();

    if (updateError) throw updateError;

    return reply.send({
      success: true,
      request: {
        ...updated,
        subjectName: getSubjectName(updated.subject_id),
      },
    });
  } catch (err) {
    console.log("REVIEW GRACE REQUEST ERROR:", err);
    return reply.code(500).send({ error: "Failed to review grace request" });
  }
};
