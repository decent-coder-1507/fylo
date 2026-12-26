import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import * as authService from "./auth.service";

const required = (value: unknown, name: string): string => {
    if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `${name} is required`);
    return value;
};

export const getAuthStatusController = async (_req: Request, res: Response) => {
    res.json(await authService.getAuthStatus());
};

export const sendCodeController = async (req: Request, res: Response) => {
    res.json(await authService.sendCode(required(req.body?.phoneNumber, "A phone number").trim()));
};

export const submitCodeController = async (req: Request, res: Response) => {
    res.json(await authService.submitCode(required(req.body?.code, "The code").trim()));
};

export const submitPasswordController = async (req: Request, res: Response) => {
    res.json(await authService.submitPassword(required(req.body?.password, "The password")));
};

export const logoutController = async (_req: Request, res: Response) => {
    res.json(await authService.logout());
};
