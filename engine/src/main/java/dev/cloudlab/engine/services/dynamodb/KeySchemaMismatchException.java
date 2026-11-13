package dev.cloudlab.engine.services.dynamodb;

import dev.cloudlab.engine.core.common.AwsException;

// A single-item call reports this as a plain ValidationException. A transaction cancels on it.
public class KeySchemaMismatchException extends AwsException {

    public KeySchemaMismatchException(String message) {
        super("ValidationException", message, 400);
    }
}
