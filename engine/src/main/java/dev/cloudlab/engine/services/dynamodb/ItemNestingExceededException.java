package dev.cloudlab.engine.services.dynamodb;

import dev.cloudlab.engine.core.common.AwsException;

public class ItemNestingExceededException extends AwsException {

    public ItemNestingExceededException() {
        super("ValidationException", DynamoDbAttributeValueValidator.NESTING_EXCEEDED, 400);
    }
}
