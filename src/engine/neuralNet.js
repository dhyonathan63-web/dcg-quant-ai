/**
 * Pure-JS Multi-Layer Perceptron (MLP: 8 -> 12 -> 3) with Backpropagation & Experience Replay.
 * Outputs Q-value estimates for [BUY, SELL, HOLD].
 */

const INPUT_SIZE = 8;
const HIDDEN_SIZE = 12;
const OUTPUT_SIZE = 3; // 0: BUY, 1: SELL, 2: HOLD
const MAX_REPLAY_BUFFER = 25000;

function randWeight(scale) {
  return Number(((Math.random() * 2 - 1) * scale).toFixed(5));
}

export function createNeuralNet() {
  const scale1 = Math.sqrt(2 / (INPUT_SIZE + HIDDEN_SIZE));
  const scale2 = Math.sqrt(2 / (HIDDEN_SIZE + OUTPUT_SIZE));

  const w1 = Array.from({ length: HIDDEN_SIZE }, () =>
    Array.from({ length: INPUT_SIZE }, () => randWeight(scale1))
  );
  const b1 = Array.from({ length: HIDDEN_SIZE }, () => 0);

  const w2 = Array.from({ length: OUTPUT_SIZE }, () =>
    Array.from({ length: HIDDEN_SIZE }, () => randWeight(scale2))
  );
  const b2 = Array.from({ length: OUTPUT_SIZE }, () => 0);

  return {
    w1,
    b1,
    w2,
    b2,
    replayBuffer: [],
    trainSteps: 0,
    lastLoss: 0,
  };
}

export function forwardMLP(net, input) {
  const safeInput = input && input.length === INPUT_SIZE ? input : new Array(INPUT_SIZE).fill(0);

  const hidden = new Array(HIDDEN_SIZE);
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    let sum = net.b1[h];
    const row = net.w1[h];
    for (let i = 0; i < INPUT_SIZE; i++) {
      sum += row[i] * safeInput[i];
    }
    hidden[h] = Math.tanh(sum);
  }

  const output = new Array(OUTPUT_SIZE);
  for (let o = 0; o < OUTPUT_SIZE; o++) {
    let sum = net.b2[o];
    const row = net.w2[o];
    for (let h = 0; h < HIDDEN_SIZE; h++) {
      sum += row[h] * hidden[h];
    }
    output[o] = sum;
  }

  return { hidden, output };
}

function clip(val, limit = 1.0) {
  return Math.max(-limit, Math.min(limit, val));
}

/**
 * Single SGD backpropagation step for one (state, actionIdx, targetQ) tuple.
 */
function trainStep(net, input, actionIdx, targetQ, lr = 0.025) {
  const { hidden, output } = forwardMLP(net, input);
  const pred = output[actionIdx];
  const error = clip(targetQ - pred, 2.5);
  const loss = 0.5 * error * error;

  // Output layer gradient (only for chosen actionIdx)
  const w2Row = net.w2[actionIdx];
  const hiddenGrads = new Array(HIDDEN_SIZE).fill(0);

  for (let h = 0; h < HIDDEN_SIZE; h++) {
    hiddenGrads[h] = error * w2Row[h];
    // L2 decay + clipped update
    w2Row[h] = clip(w2Row[h] + lr * error * hidden[h] - lr * 0.001 * w2Row[h], 3.0);
  }
  net.b2[actionIdx] = clip(net.b2[actionIdx] + lr * error, 2.0);

  // Hidden layer gradient (tanh derivative = 1 - h^2)
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    const dHidden = clip(hiddenGrads[h] * (1 - hidden[h] * hidden[h]), 1.5);
    const w1Row = net.w1[h];
    for (let i = 0; i < INPUT_SIZE; i++) {
      w1Row[i] = clip(w1Row[i] + lr * dHidden * input[i] - lr * 0.001 * w1Row[i], 3.0);
    }
    net.b1[h] = clip(net.b1[h] + lr * dHidden, 2.0);
  }

  return loss;
}

/**
 * Stores a new experience and runs prioritized Experience Replay over past trades.
 */
export function recordAndReplay(net, experience, gamma = 0.88, lr = 0.025) {
  const cloned = {
    w1: net.w1.map((r) => [...r]),
    b1: [...net.b1],
    w2: net.w2.map((r) => [...r]),
    b2: [...net.b2],
    replayBuffer: [...(net.replayBuffer || [])],
    trainSteps: net.trainSteps || 0,
    lastLoss: net.lastLoss || 0,
  };

  if (experience && experience.input && experience.input.length === INPUT_SIZE) {
    cloned.replayBuffer.push(experience);
    if (cloned.replayBuffer.length > MAX_REPLAY_BUFFER) {
      cloned.replayBuffer.shift();
    }
  }

  // Always train on the newest experience first
  let totalLoss = 0;
  let count = 0;

  const batch = [];
  if (experience) batch.push(experience);

  // Sample up to 24 past experiences (half prioritized by |reward|, half random from massive memory)
  const buf = cloned.replayBuffer;
  if (buf.length > 1) {
    const sortedByImpact = [...buf].sort((a, b) => Math.abs(b.reward) - Math.abs(a.reward));
    const topK = sortedByImpact.slice(0, Math.min(12, sortedByImpact.length));
    batch.push(...topK);

    for (let k = 0; k < Math.min(12, buf.length); k++) {
      batch.push(buf[Math.floor(Math.random() * buf.length)]);
    }
  }

  for (const exp of batch) {
    if (!exp || !exp.input || exp.input.length !== INPUT_SIZE) continue;
    const nextOut = exp.nextInput ? forwardMLP(cloned, exp.nextInput).output : [0, 0, 0];
    const maxNextQ = Math.max(nextOut[0], nextOut[1], nextOut[2]);
    const targetQ = exp.reward + gamma * maxNextQ;
    totalLoss += trainStep(cloned, exp.input, exp.actionIdx, targetQ, lr);
    count++;
  }

  cloned.trainSteps += count;
  cloned.lastLoss = count > 0 ? Number((totalLoss / count).toFixed(4)) : cloned.lastLoss;
  return cloned;
}
