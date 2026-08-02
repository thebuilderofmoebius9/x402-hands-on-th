import { createPublicClient, createWalletClient, http, defineChain, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { ExactEvmScheme as ClientScheme } from "@x402/evm/exact/client";
import { ExactEvmScheme as FacilitatorScheme } from "@x402/evm/exact/facilitator";
import { toClientEvmSigner, toFacilitatorEvmSigner } from "@x402/evm";

const RPC = "http://127.0.0.1:8547";
const TOKEN = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const local = defineChain({ id: 31337, name: "anvil", nativeCurrency:{name:"E",symbol:"E",decimals:18}, rpcUrls:{default:{http:[RPC]}} });

const artifact = JSON.parse(readFileSync("./out/USDCLike.sol/USDCLike.json", "utf8"));
const abi = artifact.abi;

const buyer       = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil #1
const seller      = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // anvil #2
const facilitator = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil #0

const pub = createPublicClient({ chain: local, transport: http(RPC) });
const facWallet = createWalletClient({ account: facilitator, chain: local, transport: http(RPC) }).extend(publicActions);
const depWallet = createWalletClient({ account: facilitator, chain: local, transport: http(RPC) });

const bal = a => pub.readContract({ address: TOKEN, abi, functionName: "balanceOf", args: [a] });
const fmt = v => (Number(v) / 1e6).toFixed(6);

// mint 10 USDC to buyer
const mintTx = await depWallet.writeContract({ address: TOKEN, abi, functionName: "mint", args: [buyer.address, 10_000_000n] });
await pub.waitForTransactionReceipt({ hash: mintTx });

console.log("=== ROLES ===");
console.log("buyer      ", buyer.address);
console.log("seller     ", seller.address);
console.log("facilitator", facilitator.address);
console.log("token      ", TOKEN, "(EIP-3009, name='USD Coin' version='2')");
console.log("chain      ", await pub.getChainId(), "block", await pub.getBlockNumber());

console.log("\n=== 1. SERVER: 402 PaymentRequirements ===");
const requirements = {
  scheme: "exact",
  network: "eip155:31337",
  amount: "1000000",                     // 1.000000 USDC
  asset: TOKEN,
  payTo: seller.address,
  resource: "http://localhost:4021/paid",
  description: "Atom x402 proof",
  mimeType: "application/json",
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
};
console.log(JSON.stringify(requirements, null, 1));

console.log("\n=== 2. CLIENT: sign with real @x402/evm ExactEvmScheme ===");
const clientSigner = toClientEvmSigner(buyer, pub);
const client = new ClientScheme(clientSigner);
const result = await client.createPaymentPayload(2, requirements);
console.log("payload.authorization =", JSON.stringify(result.payload.authorization, null, 1));
console.log("payload.signature     =", result.payload.signature);
console.log("signature length      =", result.payload.signature.length, "chars (65-byte ECDSA)");

const paymentPayload = { x402Version: result.x402Version, accepted: { scheme: "exact", network: "eip155:31337" }, payload: result.payload };

console.log("\n=== 3. FACILITATOR: verify ===");
const facSigner = toFacilitatorEvmSigner({ ...facWallet, address: facilitator.address, readContract: facWallet.readContract.bind(facWallet), verifyTypedData: facWallet.verifyTypedData.bind(facWallet), writeContract: a => facWallet.writeContract({...a, account: facilitator, chain: local}), sendTransaction: a => facWallet.sendTransaction({...a, account: facilitator, chain: local}), waitForTransactionReceipt: facWallet.waitForTransactionReceipt.bind(facWallet), getCode: facWallet.getCode.bind(facWallet) });
const fac = new FacilitatorScheme(facSigner);
const verify = await fac.verify(paymentPayload, requirements);
console.log(JSON.stringify(verify, null, 1));

console.log("\n=== balances BEFORE settle ===");
console.log("buyer ", fmt(await bal(buyer.address)), "USDC   seller", fmt(await bal(seller.address)), "USDC");

console.log("\n=== 4. FACILITATOR: settle ON-CHAIN ===");
const settle = await fac.settle(paymentPayload, requirements);
console.log(JSON.stringify(settle, null, 1));

if (settle.transaction) {
  const rc = await pub.getTransactionReceipt({ hash: settle.transaction });
  console.log("receipt status  =", rc.status, "| block", rc.blockNumber, "| gasUsed", rc.gasUsed);
  console.log("receipt from    =", rc.from, "(facilitator paid the gas — buyer paid ZERO gas)");
  console.log("logs emitted    =", rc.logs.length);
}

console.log("\n=== balances AFTER settle ===");
console.log("buyer ", fmt(await bal(buyer.address)), "USDC   seller", fmt(await bal(seller.address)), "USDC");

console.log("\n=== 5. REPLAY the same signed payload (nonce must be burned) ===");
const replay = await fac.verify(paymentPayload, requirements);
console.log("verify again ->", JSON.stringify(replay));
