CREATE TABLE staging.orders (
    order_id     VARCHAR(36) PRIMARY KEY,
    order_date   DATE NOT NULL,
    total_amount NUMERIC(12, 2) NOT NULL
);
