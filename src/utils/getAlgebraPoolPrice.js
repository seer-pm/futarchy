import { ethers } from "ethers";
import { getRpcProvider } from './rpcClient';

// Mock mode for testing - set to true to avoid RPC calls
const MOCK_MODE = false;

const POOL_ABI = [
  {
    name: "globalState",
    outputs: [
      { type: "uint160", name: "price" }, // sqrtPriceX96
      { type: "int24", name: "tick" },
      { type: "uint16", name: "lastFee" },
      { type: "uint8", name: "pluginConfig" },
      { type: "uint16", name: "communityFee" },
      { type: "bool", name: "unlocked" },
    ],
    inputs: [],
    stateMutability: "view",
    type: "function",
  },
];

// Pool contract instances by address
const poolContracts = new Map();

// Track loading states to prevent duplicate requests
const loadingStates = new Map();

// Track retry states to prevent multiple retries
const retryStates = new Map();

// Track rate limit cooldowns per RPC
const rateLimitCooldowns = new Map();

const CACHE_DURATION = 30 * 1000; // 30 seconds in milliseconds
const BASE_RETRY_DELAY = 30 * 1000; // 30 seconds base delay
const RANDOM_RETRY_RANGE = 10 * 1000; // 1-10 seconds additional random delay

// Check if error is rate limit or CORS related
function isRateLimitError(error) {
  const errorMessage = error.message?.toLowerCase() || '';
  const errorCode = error.code;
  
  return (
    errorCode === 429 ||
    errorMessage.includes('429') ||
    errorMessage.includes('rate limit') ||
    errorMessage.includes('cors') ||
    errorMessage.includes('too many requests') ||
    errorMessage.includes('network error') ||
    errorMessage.includes('fetch')
  );
}

// Wait for rate limit cooldown
async function waitForCooldown(address) {
  const cooldownUntil = rateLimitCooldowns.get(address);
  if (cooldownUntil && Date.now() < cooldownUntil) {
    const waitTime = cooldownUntil - Date.now();
    console.log(`[RATE LIMIT] Waiting ${Math.ceil(waitTime / 1000)}s for cooldown on pool:`, address);
    await new Promise(resolve => setTimeout(resolve, waitTime));
  }
}

// Set rate limit cooldown with random delay
function setRateLimitCooldown(address) {
  const randomDelay = Math.floor(Math.random() * RANDOM_RETRY_RANGE) + 1000; // 1-10 seconds
  const totalDelay = BASE_RETRY_DELAY + randomDelay;
  const cooldownUntil = Date.now() + totalDelay;
  
  rateLimitCooldowns.set(address, cooldownUntil);
  console.log(`[RATE LIMIT] Setting cooldown for ${Math.ceil(totalDelay / 1000)}s on pool:`, address);
}

// Endpoint fallback happens in the shared transport (utils/rpcClient.js).
async function readPoolPrice(address) {
  let pool = poolContracts.get(address);
  if (!pool) {
    pool = new ethers.Contract(address, POOL_ABI, getRpcProvider(100));
    poolContracts.set(address, pool);
  }
  const globalState = await pool.globalState();
  const sqrtPriceX96 = globalState.price;
  return (Number(sqrtPriceX96) ** 2) / 2 ** 192;
}

// Returns the price of token0 in terms of token1
export async function getAlgebraPoolPrice(poolConfig) {
  const address = poolConfig.address;
  console.log("[CALL START] getAlgebraPoolPrice called for pool:", address);
  
  // IMMEDIATE deduplication - check all states first before doing ANYTHING
  if (loadingStates.has(address)) {
    console.log("[EARLY DEDUP] Already loading pool:", address);
    return await loadingStates.get(address);
  }
  
  if (retryStates.has(address)) {
    console.log("[EARLY RETRY DEDUP] Already retrying pool:", address);
    return await retryStates.get(address);
  }
  
  const now = Date.now();
  
  // Check if we're in a rate limit cooldown
  const cooldownUntil = rateLimitCooldowns.get(address);
  if (cooldownUntil && now < cooldownUntil) {
    const waitTime = cooldownUntil - now;
    console.log(`[COOLDOWN ACTIVE] Pool ${address} is in cooldown for ${Math.ceil(waitTime / 1000)}s more`);
    
    // If already in cooldown, don't make any new requests
    if (poolConfig.price && poolConfig.priceTimestamp) {
      console.log("[COOLDOWN CACHE] Using stale cache during cooldown for pool:", address);
      return poolConfig.price;
    }
    
    // If no cache, wait for cooldown and then try (but only one caller should do this)
    if (!retryStates.has(address)) {
      const cooldownRetryPromise = (async () => {
        try {
          await waitForCooldown(address);
          console.log("[COOLDOWN RETRY] Retrying after cooldown for pool:", address);
          return await getAlgebraPoolPrice(poolConfig); // Recursive call after cooldown
        } finally {
          retryStates.delete(address);
        }
      })();
      
      retryStates.set(address, cooldownRetryPromise);
      return await cooldownRetryPromise;
    } else {
      console.log("[COOLDOWN WAIT] Waiting for existing cooldown retry for pool:", address);
      return await retryStates.get(address);
    }
  }
  
  // Check if poolConfig already has a recent price
  if (poolConfig.price && poolConfig.priceTimestamp) {
    if (now - poolConfig.priceTimestamp < CACHE_DURATION) {
      console.log("[CACHE HIT] Using cached price for pool:", address, "Price:", poolConfig.price);
      return poolConfig.price;
    } else {
      console.log("[CACHE EXPIRED] Cache expired for pool:", address, "Age:", (now - poolConfig.priceTimestamp) / 1000, "seconds");
    }
  } else {
    console.log("[CACHE MISS] No cached price for pool:", address);
  }

  // Mock mode - return test data without RPC calls but still test caching
  if (MOCK_MODE) {
    console.log("[MOCK MODE] Simulating RPC call for pool:", address);
    
    // Create promise for this request and store it
    const loadingPromise = (async () => {
      try {
        // Simulate network delay
        await new Promise(resolve => setTimeout(resolve, 100));
        
        const mockPrice = 0.98765 + Math.random() * 0.02; // Slight variation for testing
        
        // Cache the result in poolConfig
        poolConfig.price = mockPrice;
        poolConfig.priceTimestamp = now;
        
        console.log("[MOCK COMPLETE] Cached mock price:", mockPrice, "for pool:", address);
        return mockPrice;
      } finally {
        // Remove from loading states when done
        loadingStates.delete(address);
      }
    })();
    
    // Store the promise so other calls can wait for it
    loadingStates.set(address, loadingPromise);
    
    return await loadingPromise;
  }

  console.log("[RPC START] Making RPC call for pool:", address);
  
  // Create promise for this request and store it IMMEDIATELY
  const loadingPromise = (async () => {
    try {
      const price = await readPoolPrice(address);
      
      // Cache the result in poolConfig
      poolConfig.price = price;
      poolConfig.priceTimestamp = now;
      
      // Clear any rate limit cooldown on success
      rateLimitCooldowns.delete(address);
      
      console.log("[RPC SUCCESS] Got price:", price, "for pool:", address);
      return price;
    } catch (error) {
      console.log("[RPC ERROR] Price read failed for pool:", address, error.message);
      
      // Check if it's a rate limit error
      if (isRateLimitError(error)) {
        console.log("[RATE LIMIT DETECTED] Setting cooldown for pool:", address);
        setRateLimitCooldown(address);
      }
      
      // Throw the error - cooldown logic will handle retries on subsequent calls
      throw error;
    } finally {
      // Always remove from loading states when done
      console.log("[CLEANUP] Removing loading state for pool:", address);
      loadingStates.delete(address);
    }
  })();
  
  // Store the promise so other calls can wait for it
  loadingStates.set(address, loadingPromise);
  
  return await loadingPromise;
}
