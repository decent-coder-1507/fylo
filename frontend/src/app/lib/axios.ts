import axios from "axios";
import { getAccessToken, setAccessToken } from "@/lib/access-token";

export const api = axios.create({
    // A built web app is normally served by the Fylo server itself, so the API is at the same address
    baseURL: process.env.NEXT_PUBLIC_API_URL
        || (process.env.NODE_ENV === "production" ? "/api" : "http://localhost:5000/api"),
    withCredentials: true,
})

api.interceptors.request.use((config) => {
    const token = getAccessToken();
    if (token && !config.headers.Authorization) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

// Forget the saved token once the server rejects it, which brings the unlock screen back.
// Requests that were sent with an older token are ignored.
api.interceptors.response.use(undefined, (error) => {
    const rejected = error.response?.data?.code === "ACCESS_TOKEN_REQUIRED";
    if (rejected && error.config?.headers?.Authorization === `Bearer ${getAccessToken()}`) {
        setAccessToken(null);
    }
    return Promise.reject(error);
});