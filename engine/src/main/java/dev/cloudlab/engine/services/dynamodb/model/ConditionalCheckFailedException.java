package dev.cloudlab.engine.services.dynamodb.model;

import com.fasterxml.jackson.databind.JsonNode;
import dev.cloudlab.engine.core.common.AwsException;


public class ConditionalCheckFailedException extends AwsException {

    private final JsonNode item;

    public ConditionalCheckFailedException(JsonNode Item) {
        super("ConditionalCheckFailedException", "The conditional request failed", 400);
        this.item = Item;
    }

    public JsonNode getItem() {
        return item;
    }
}
