package dev.cloudlab.engine.services.iot;

public record IotPublishEvent(String topic, byte[] payload) {
}
