CREATE VIEW reporting.daily_revenue AS
SELECT
    order_date,
    SUM(total_amount) AS revenue
FROM staging.orders
GROUP BY order_date;
