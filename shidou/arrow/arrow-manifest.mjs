// build.mjs が書いた。手で直さない。模型のファイルは Arrow の配布物の SHA256SUMS.txt と照らしてある。
export const ARROW = Object.freeze({"version":"Arrow v1.3-H60000","policy":"v1.1-second-five","teavm":"0.17.1","source":"arrow-web-source.zip"});
export const MODEL_FILES = Object.freeze({
  "weights": {
    "path": "model/weights.bin",
    "bytes": 19616504,
    "sha256": "11b307f9cea9d5b581d86926274e3ace26583435e03df5b9bcb36f1c4db4c6b1"
  },
  "modelJson": {
    "path": "model/model.json",
    "bytes": 308,
    "sha256": "f927d4bf655e6a2567a4bef86960ae9fd9ae78a921453905c3fc77b3c5bd9d02"
  },
  "policy": {
    "path": "model/arrow-policy.txt",
    "bytes": 17,
    "sha256": "5b7dc9a6abeff4df1fb4acd78ded02cb2c6a726873c9946675e47f7a9e49391b"
  }
});
for (const file of Object.values(MODEL_FILES)) Object.freeze(file);
