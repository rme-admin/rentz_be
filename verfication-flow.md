let me know for the aadhaar authentication what is required from my end? and also let me know your opionion about this flow; because user shouldn't feel like the kyc is too time taking; 

while registration user gives the email, password (not if google signin), but we need option to update password in profile. and also option to request account deletion, but the link willl be hidden in the profile page; and instructions will be there in the terms and condition page; if  email and password basis login then we have the email otp verification for registration.

once the user logs in first he has to fill the basic details, that are first and last name(optional), gender, country code(default +91), phone number. name should be as per the govt id proof.

once registered he will have complete access to the user features.

now user want to purchase anything, then when he presses rent, at that time we check if the aadhaar ekyc is complete or not and status of that, whether it is expired (say 1 year and in some cases when admin triggers varification request)

if(AADHAAR_EKYC==false) {
    1. Aadhar verification popup shows up.
    2. when clicked on initiate Aadhaar Verification, takes the user to /profile/eKYC where user will be completing the ekyc through cashfree api request (i am not sure how it is done, whether they have their interface or we have to build it, probably they have it)
    3. once verification done, user will be redirected to the previously requested rent items rental form.
}
else {
    continue;
}

1. Rental request form will open
2. user selects the plan>> daily, weekly or monthly
3. user selects number of days or weeks or months;
4. user selects the start date, based on the start date the end date will be shown. (monthly means one entire month, say if there is 31 days, he will get 31 days)
5. enters the requested id card number, uploads the pdf file of the request id proof
6. Selfie capturing will takes place (we need to check if any api is also there for this)
7. if the request is for items above 5k, then we check if the PAN eKYC is done or not
    if (PAN_EKYC==false){
        1. popup informing to finish the PAN verification will popup, on clickong initiate PAN Verification, it will redirect to profile/eKYC. where he will need to enter pan details and cashfree will habdle the verification
        2. redirects to the previously filled form (we might need to keep it as draft for atleast 30 mins)
    }
8. now we have two scenarios, the items are of less value, then our team in the admin access just checks if the Aadhaar verified, name in the account, provided id proof details match or not and selfie and the id proof image matches or not we need to check. Second scenario is where the item is more valuable, in this scenario the previous all steps will be there, along with that our agent will contact the customer for video KYC, where the agent will ask for original id proof and captures the photo and verifies the docs (5 mins process), for calling we use the google meet for now, but we might need internal portal, so that verification can be conducted through the website itself, instead of depending on other platform.
9. if everything is OK, we move the application to the lender for approval, else we reject or send for more info.
10. in lender portal he can next approves the rental request and user will get notified to sign the agreement, pay the advance amount (no rent amount at this moment, rent will be deducted from the advance amount while returning).
11. once the payment is done, if it is home delivery, we start the home delivery, if it is collection from hub, user can immediately collect the item from that location.
12. After this, there wont be any option to extend the lend period, it can only be done from admin side; for that the user has to write a mail or call our team atleast 36 hours prior to the return deadline, so that team can check if possible to extend the rental. 
13. if the deadline is reached, then as set by admin pannel the late fee fine will be applicable ''(total_number_of_days*rental_amount+number_of_extra_days*rental_amount*interest_rate)'' ; and for the rental item the status becomes 'overdue' and user will not be able to rent anything, and also late fine will be applicable.
14. to return the item, user has to initiate the return, he has to select mode of return (collect from home or return at collection hub): returning to the collection hub is manual process, no fee involved; the home collection, will be having delivery fee involved, it will be same as that of the delivery fee and the person will come to the same location as where the item was delivered.
15. if the location is different or so, the admin side user can reject the request and it will again goes to the previous status, and it can also later move to the overdue as time passes.
