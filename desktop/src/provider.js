// Internet companies register long or technical names. People know the short one.
const NUMBERS = { 17557: 'PTCL', 45595: 'PTCL' }; // network numbers, for when the name says nothing
const SHORT = [
  [/pakistan telecom|\bdslam\b/i, 'PTCL'], [/nayatel/i, 'Nayatel'], [/transworld/i, 'Transworld'], [/storm\s?fiber|cyber internet/i, 'StormFiber'],
  [/pmcl|jazz|mobilink|pakistan mobile/i, 'Jazz'], [/telenor/i, 'Telenor'], [/zong|cmpak/i, 'Zong'], [/ufone/i, 'Ufone'], [/wateen/i, 'Wateen'],
  [/special communication/i, 'SCO'],
];

const providerName = (name, number) => NUMBERS[number] || SHORT.find(([pattern]) => pattern.test(name))?.[1]
  || name.replace(/[,\s]*(\(?(pvt|private)\.?\)?|ltd\.?|limited|inc\.?|llc|plc|corporation|company)\b[.)]*/gi, '').trim().slice(0, 28);

module.exports = { providerName };
