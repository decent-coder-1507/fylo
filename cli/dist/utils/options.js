import { InvalidArgumentError } from "commander";
/** Reads an option that must be a whole number within limits. */
export const wholeNumber = (min, max = Number.MAX_SAFE_INTEGER) => (value) => {
    const number = Number(value);
    if (/^\d+$/.test(value) && number >= min && number <= max)
        return number;
    throw new InvalidArgumentError(max === Number.MAX_SAFE_INTEGER ? `It must be a whole number from ${min}.` : `It must be a whole number from ${min} to ${max}.`);
};
