package dev.cloudlab.engine.services.signin.model;

import dev.cloudlab.engine.services.iam.model.SessionCreds;

public record TokenResult(SessionCreds accessToken, int expiresIn,
                          String refreshToken, String idToken) {
}
