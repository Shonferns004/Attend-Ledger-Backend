import { ethers } from "ethers";
import "dotenv/config";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const loadAbi = () => {
  const artifactPath = path.join(
    __dirname,
    "../../../contract/artifacts/contracts/Attendance.sol/Attendance.json",
  );
  const fallbackAbiPath = path.join(__dirname, "../../attendanceAbi.json");

  if (fs.existsSync(artifactPath)) {
    const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
    return artifact.abi;
  }

  return JSON.parse(fs.readFileSync(fallbackAbiPath, "utf8"));
};

const abi = loadAbi();
const rpcUrl = process.env.RPC_URL || "http://127.0.0.1:8545";
const contractAddress = process.env.CONTRACT_ADDRESS;

if (!rpcUrl || !contractAddress) {
  throw new Error("Missing RPC_URL or CONTRACT_ADDRESS environment variables");
}

export const provider = new ethers.JsonRpcProvider(rpcUrl);

let signer;

if (process.env.PRIVATE_KEY) {
  signer = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
} else {
  signer = await provider.getSigner(0);
}

export const contract = new ethers.Contract(contractAddress, abi, signer);

export const isContractAvailable = async () => {
  try {
    const code = await provider.getCode(contractAddress);
    return Boolean(code && code !== "0x");
  } catch {
    return false;
  }
};

export const readContract = async (method, ...args) => {
  const available = await isContractAvailable();

  if (!available) {
    throw new Error(
      "Attendance contract is not deployed at the configured CONTRACT_ADDRESS",
    );
  }

  return contract[method](...args);
};

export default contract;
