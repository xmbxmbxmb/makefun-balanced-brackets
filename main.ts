const fs = require("node:fs");

const inputDir = "/input";
const outputDir = "/output";
const inputName = fs.readdirSync(inputDir)[0];

if (inputName === undefined || !inputName.endsWith(".in")) {
  throw new Error("No .in file found in /input");
}

const inputId = inputName.slice(0, -3);
const data = fs.readFileSync(inputDir + "/" + inputName);
const size = data.length;
const output = Buffer.allocUnsafe(size * 6);
const lookup = new Uint8Array(256);

lookup[40] = 1;
lookup[41] = 2;
lookup[91] = 3;
lookup[93] = 4;
lookup[123] = 5;
lookup[125] = 6;
lookup[10] = 7;

const stack = new Uint8Array(size + 1);
let depth = 0;
let outputLength = 0;
let valid = true;

for (let i = 0; i < size; i++) {
  const kind = lookup[data[i]];

  if (kind === 7) {
    const balanced = valid && depth === 0;
    output.writeUInt32LE(balanced ? 0x65757274 : 0x736c6166, outputLength);
    outputLength += 4;
    if (balanced) {
      output[outputLength++] = 10;
    } else {
      output.writeUInt16LE(0x0a65, outputLength);
      outputLength += 2;
    }
    depth = 0;
    valid = true;
  } else if (valid) {
    if (kind === 1 || kind === 3 || kind === 5) {
      stack[depth++] = kind;
    } else if (kind !== 0) {
      if (depth === 0 || kind !== stack[depth - 1] + 1) {
        valid = false;
      } else {
        depth--;
      }
    }
  }
}

if (size !== 0 && data[size - 1] !== 10) {
  const balanced = valid && depth === 0;
  output.writeUInt32LE(balanced ? 0x65757274 : 0x736c6166, outputLength);
  outputLength += 4;
  if (balanced) {
    output[outputLength++] = 10;
  } else {
    output.writeUInt16LE(0x0a65, outputLength);
    outputLength += 2;
  }
}

fs.writeFileSync(outputDir + "/" + inputId + ".out", output.subarray(0, outputLength));
