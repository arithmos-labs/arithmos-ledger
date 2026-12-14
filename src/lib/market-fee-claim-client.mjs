const ROBINHOOD_CHAIN_ID = "0x1237";
const FEE_CLAIM_EVENT = "0x56bcbfb310e9fc84d8e528194f9ecc6f48c25b0dde1b1c9783c811d2d2039c8a";

export async function claimMarketFees({
  provider,
  account,
  sourceVault,
  marketId,
  amount,
  kind,
  onSubmitted,
}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(account)
    || !/^0x[0-9a-fA-F]{40}$/.test(sourceVault)
    || !/^0x[0-9a-fA-F]{64}$/.test(marketId)
    || !/^[1-9]\d*$/.test(amount)) throw new Error("Fee claim details are invalid.");
  const currentChain = String(await provider.request({ method: "eth_chainId" })).toLowerCase();
  if (currentChain !== ROBINHOOD_CHAIN_ID) {
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD_CHAIN_ID }],
      });
    } catch (error) {
      if (error?.code !== 4902) throw new Error("Switch your wallet to Robinhood Chain to claim fees.");
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: ROBINHOOD_CHAIN_ID,
          chainName: "Robinhood Chain",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"],
          blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
        }],
      });
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD_CHAIN_ID }],
      });
    }
  }
  const accounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accounts) || !accounts.some(value =>
    typeof value === "string" && value.toLowerCase() === account.toLowerCase()
  )) throw new Error("The connected wallet changed. Reconnect the fee claimant account.");

  const selector = kind === "creator" ? "0x9bcf9a03" : kind === "backer" ? "0x081eef24" : "";
  if (!selector) throw new Error("Fee claim type is not supported.");
  const data = `${selector}${marketId.slice(2)}${BigInt(amount).toString(16).padStart(64, "0")}`;
  const hash = await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: account, to: sourceVault, data }],
  });
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new Error("The wallet did not return a valid fee-claim transaction hash.");
  }
  // Lets the UI show the transaction hash while the receipt is still pending.
  if (typeof onSubmitted === "function") onSubmitted(hash);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [hash],
    });
    if (receipt) {
      if (receipt.status !== "0x1" && receipt.status !== "0x01") {
        throw new Error("Robinhood reverted the fee-claim transaction.");
      }
      const event = receipt.logs?.find(log =>
        log.address?.toLowerCase() === sourceVault.toLowerCase()
          && log.topics?.[0]?.toLowerCase() === FEE_CLAIM_EVENT
          && log.topics?.[2]?.toLowerCase() === marketId.toLowerCase()
          && log.topics?.[3]?.toLowerCase() === `0x${account.slice(2).toLowerCase().padStart(64, "0")}`,
      );
      if (!event?.topics?.[1]) throw new Error("The transaction succeeded without a matching FeeClaimed event.");
      return { status: "confirmed", transactionHash: hash, claimId: event.topics[1], blockNumber: receipt.blockNumber };
    }
    await new Promise(resolve => setTimeout(resolve, 2_000));
  }
  return { status: "pending", transactionHash: hash };
}
