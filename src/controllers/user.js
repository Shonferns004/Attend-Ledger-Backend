import crypto from "crypto";
import { ethers } from "ethers";
import { supabase } from "../config/db.js";
import jwt from "jsonwebtoken";

const teacherChallenges = new Map();

const normalizeWallet = (wallet) => {
  if (!wallet || typeof wallet !== "string") {
    return null;
  }

  try {
    return ethers.getAddress(wallet).toLowerCase();
  } catch {
    return null;
  }
};

const getTeacherWalletAllowList = () =>
  new Set(
    (process.env.TEACHER_WALLETS || "")
      .split(",")
      .map((wallet) => normalizeWallet(wallet.trim()))
      .filter(Boolean),
  );

const issueToken = (payload) =>
  jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1d" });

export const checkStudent = async (req, reply) => {
  const { identifier, password } = req.body;

  if (!identifier || !password) {
    return reply.code(400).send({ error: "Missing credentials" });
  }

  try {
    const { data: student, error } = await supabase
      .from("students")
      .select("*")
      .or(`pid.eq.${identifier},email.eq.${identifier}`)
      .maybeSingle();

    if (error || !student) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    const storedPassword = student.password ?? student.passcode ?? null;

    if (storedPassword && storedPassword !== password) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    const token = issueToken({
      id: student.id,
      pid: student.pid,
      wallet: student.wallet,
      role: "student",
    });

    return reply.code(200).send({
      success: true,
      token,
      student: {
        id: student.id,
        name: student.name,
        roll: student.roll,
        pid: student.pid,
        email: student.email,
        wallet: student.wallet,
      },
    });
  } catch (err) {
    return reply.code(500).send({ error: "Server error" });
  }
};

export const verifyAuth = async (request, reply) => {
  try {
    const token = request.headers.authorization?.split(" ")[1];

    if (!token) throw new Error("No token");

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    request.user = decoded;
  } catch {
    return reply.status(401).send({ error: "Unauthorized" });
  }
};

export const verifyTeacherAuth = async (request, reply) => {
  const authResult = await verifyAuth(request, reply);

  if (authResult?.statusCode) {
    return authResult;
  }

  if (request.user?.role !== "teacher") {
    return reply.status(403).send({ error: "Teacher access required" });
  }
};

export const requestTeacherChallenge = async (req, reply) => {
  const wallet = normalizeWallet(req.body?.wallet);

  if (!wallet) {
    return reply.code(400).send({ error: "Invalid wallet address" });
  }

  const allowList = getTeacherWalletAllowList();

  if (allowList.size > 0 && !allowList.has(wallet)) {
    return reply.code(403).send({
      error: "Wallet is not authorized for teacher access",
    });
  }

  const nonce = crypto.randomBytes(16).toString("hex");
  const message = [
    "SFIT Teacher Panel Login",
    `Wallet: ${wallet}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join("\n");

  teacherChallenges.set(wallet, {
    message,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });

  return reply.send({ wallet, message });
};

export const verifyTeacherWallet = async (req, reply) => {
  const wallet = normalizeWallet(req.body?.wallet);
  const signature = req.body?.signature;

  if (!wallet || !signature) {
    return reply.code(400).send({ error: "Wallet and signature are required" });
  }

  const challenge = teacherChallenges.get(wallet);

  if (!challenge || challenge.expiresAt < Date.now()) {
    teacherChallenges.delete(wallet);
    return reply.code(401).send({ error: "Login challenge expired" });
  }

  const allowList = getTeacherWalletAllowList();

  if (allowList.size > 0 && !allowList.has(wallet)) {
    teacherChallenges.delete(wallet);
    return reply.code(403).send({
      error: "Wallet is not authorized for teacher access",
    });
  }

  try {
    const recovered = normalizeWallet(
      ethers.verifyMessage(challenge.message, signature),
    );

    if (recovered !== wallet) {
      teacherChallenges.delete(wallet);
      return reply.code(401).send({ error: "Signature does not match wallet" });
    }

    teacherChallenges.delete(wallet);

    const token = issueToken({
      wallet,
      role: "teacher",
    });

    return reply.send({
      success: true,
      token,
      teacher: {
        wallet,
        label: `${wallet.slice(0, 6)}...${wallet.slice(-4)}`,
      },
    });
  } catch {
    teacherChallenges.delete(wallet);
    return reply.code(401).send({ error: "Invalid wallet signature" });
  }
};

export const me = async (req, reply) => {
  const { data, error } = await supabase
    .from("students")
    .select("*")
    .eq("id", req.user.id)
    .single();

  if (error) return reply.status(400).send(error);

  reply.send(data);
};
export const getStudents = async (req, reply) => {
  const wallet = req.params?.wallet?.toLowerCase();

  const query = supabase.from("students").select("*");

  const { data, error } = wallet
    ? await query.eq("wallet", wallet).maybeSingle()
    : await query;

  if (error) return reply.status(400).send(error);

  reply.send(data);
};
